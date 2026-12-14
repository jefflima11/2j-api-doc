import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import YAML from 'yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const databaseUrl = process.env.DATABASE_URL?.trim() || '';
const usersFile = process.env.BUILDER_USERS_FILE
    ? path.resolve(process.env.BUILDER_USERS_FILE)
    : path.resolve(__dirname, '../data/users.json');
const openApiFile = process.env.BUILDER_OPENAPI_FILE
    ? path.resolve(process.env.BUILDER_OPENAPI_FILE)
    : path.resolve(__dirname, '../docs/openapi.yaml');
const openApiSeedFile = path.resolve(__dirname, '../docs/openapi.yaml');
const stateTable = 'twoj_api_doc_state';
const documentVersions = new WeakMap();
const userVersions = new WeakMap();
let pool = null;
let databaseUsers = null;
let databaseUsersVersion = 0;
let databaseOpenApiContent = null;
let databaseOpenApiVersion = 0;
let usersWriteQueue = Promise.resolve();
let openApiWriteQueue = Promise.resolve();

export class StorageConflictError extends Error {
    constructor(message) {
        super(message);
        this.statusCode = 409;
    }
}

class StorageError extends Error {
    constructor(message, cause) {
        super(message);
        this.statusCode = 500;
        this.cause = cause;
    }
}

export function usesDatabase() {
    return Boolean(databaseUrl);
}

function validateUsers(users) {
    if (!Array.isArray(users) || users.some((user) => !user || typeof user.username !== 'string'
        || typeof user.passwordHash !== 'string' || typeof user.active !== 'boolean'
        || !Array.isArray(user.groups))) {
        throw new Error('O armazenamento contém uma lista de contas inválida.');
    }
    return users;
}

function validateOpenApi(content) {
    const document = YAML.parse(content);
    if (!document || typeof document !== 'object' || Array.isArray(document)
        || !document.openapi || !document.info) {
        throw new Error('O armazenamento não contém uma especificação OpenAPI válida.');
    }
}

function databaseConnectionString() {
    let url;
    try {
        url = new URL(databaseUrl);
    } catch {
        throw new Error('DATABASE_URL precisa ser uma URL PostgreSQL válida.');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
        throw new Error('DATABASE_URL precisa usar o protocolo PostgreSQL.');
    }
    const sslMode = url.searchParams.get('sslmode');
    if (!sslMode || ['disable', 'allow', 'prefer'].includes(sslMode)) {
        url.searchParams.set('sslmode', 'require');
    }
    return url.toString();
}

export async function initializeStorage() {
    if (!usesDatabase() || pool) return;

    pool = new Pool({
        connectionString: databaseConnectionString(),
        max: 2,
        connectionTimeoutMillis: 10000
    });

    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS ${stateTable} (
                id SMALLINT PRIMARY KEY CHECK (id = 1),
                users JSONB NOT NULL DEFAULT '[]'::jsonb,
                users_version BIGINT NOT NULL DEFAULT 0,
                openapi_yaml TEXT NOT NULL,
                openapi_version BIGINT NOT NULL DEFAULT 0,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        `);

        const initialDocument = fs.readFileSync(openApiSeedFile, 'utf8');
        validateOpenApi(initialDocument);
        await pool.query(
            `INSERT INTO ${stateTable} (id, users, openapi_yaml)
             VALUES (1, '[]'::jsonb, $1)
             ON CONFLICT (id) DO NOTHING`,
            [initialDocument]
        );

        const result = await pool.query(
            `SELECT users, users_version, openapi_yaml, openapi_version FROM ${stateTable} WHERE id = 1`
        );
        if (!result.rows.length) throw new Error('Não foi possível inicializar o armazenamento PostgreSQL.');

        databaseUsers = validateUsers(result.rows[0].users);
        databaseUsersVersion = Number(result.rows[0].users_version);
        userVersions.set(databaseUsers, databaseUsersVersion);
        databaseOpenApiContent = result.rows[0].openapi_yaml;
        databaseOpenApiVersion = Number(result.rows[0].openapi_version);
        validateOpenApi(databaseOpenApiContent);
    } catch (error) {
        await pool.end();
        pool = null;
        throw error;
    }
}

export async function readUsers() {
    if (usesDatabase()) {
        if (!pool || !databaseUsers) throw new Error('O armazenamento PostgreSQL ainda não foi inicializado.');
        userVersions.set(databaseUsers, databaseUsersVersion);
        return databaseUsers;
    }

    try {
        const content = fs.readFileSync(usersFile, 'utf8');
        const parsed = JSON.parse(content);
        if (!Array.isArray(parsed)) throw new Error('O arquivo de usuários precisa conter uma lista.');
        if (parsed.some((user) => !user || typeof user.username !== 'string'
            || typeof user.passwordHash !== 'string' || typeof user.active !== 'boolean'
            || !Array.isArray(user.groups))) {
            throw new Error('O arquivo de usuários contém uma conta inválida.');
        }
        return parsed;
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
}

export async function writeUsers(users) {
    validateUsers(users);
    if (usesDatabase()) {
        if (!pool) throw new Error('O armazenamento PostgreSQL ainda não foi inicializado.');
        const snapshot = JSON.stringify(users);
        const expectedVersion = userVersions.get(users) ?? databaseUsersVersion;
        const operation = usersWriteQueue.then(async () => {
            try {
                const result = await pool.query(
                    `UPDATE ${stateTable}
                     SET users = $1::jsonb, users_version = users_version + 1, updated_at = CURRENT_TIMESTAMP
                     WHERE id = 1 AND users_version = $2`,
                    [snapshot, expectedVersion]
                );
                if (!result.rowCount) {
                    const current = await pool.query(
                        `SELECT users, users_version FROM ${stateTable} WHERE id = 1`
                    );
                    if (current.rows.length) {
                        databaseUsers = validateUsers(current.rows[0].users);
                        databaseUsersVersion = Number(current.rows[0].users_version);
                        userVersions.set(databaseUsers, databaseUsersVersion);
                    }
                    throw new StorageConflictError('As contas foram alteradas por outra solicitação. Atualize e tente novamente.');
                }
                databaseUsers = JSON.parse(snapshot);
                databaseUsersVersion = expectedVersion + 1;
                userVersions.set(databaseUsers, databaseUsersVersion);
            } catch (error) {
                if (error instanceof StorageConflictError) throw error;
                try {
                    const result = await pool.query(
                        `SELECT users, users_version FROM ${stateTable} WHERE id = 1`
                    );
                    if (result.rows.length) {
                        databaseUsers = validateUsers(result.rows[0].users);
                        databaseUsersVersion = Number(result.rows[0].users_version);
                        userVersions.set(databaseUsers, databaseUsersVersion);
                    }
                } catch (loadError) {
                    error.recoveryError = loadError;
                }
                const storageError = new StorageError('Falha ao salvar as contas no PostgreSQL.', error);
                throw storageError;
            }
        });
        usersWriteQueue = operation.catch(() => {});
        return operation;
    }

    const directory = path.dirname(usersFile);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryFile = `${usersFile}.${randomBytes(8).toString('hex')}.tmp`;
    fs.writeFileSync(temporaryFile, `${JSON.stringify(users, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporaryFile, usersFile);
}

export async function readOpenApiDocument() {
    let content;
    if (usesDatabase()) {
        if (!pool || databaseOpenApiContent === null) {
            throw new Error('O armazenamento PostgreSQL ainda não foi inicializado.');
        }
        content = databaseOpenApiContent;
    } else {
        content = fs.readFileSync(openApiFile, 'utf8');
    }

    const document = YAML.parse(content);
    if (!document || typeof document !== 'object' || Array.isArray(document)
        || !document.openapi || !document.info) {
        throw new Error('O arquivo openapi.yaml não contém uma especificação OpenAPI válida.');
    }
    if (usesDatabase()) documentVersions.set(document, databaseOpenApiVersion);
    document.paths ??= {};
    document.tags ??= [];
    return document;
}

export async function writeOpenApiDocument(document) {
    const content = YAML.stringify(document, { lineWidth: 0 });
    const expectedVersion = documentVersions.get(document);
    await writeOpenApiContent(content, expectedVersion);
}

export async function writeOpenApiContent(content, expectedVersion = databaseOpenApiVersion) {
    validateOpenApi(content);
    if (!usesDatabase()) {
        fs.writeFileSync(openApiFile, content, 'utf8');
        return;
    }
    if (!pool) throw new Error('O armazenamento PostgreSQL ainda não foi inicializado.');

    const operation = openApiWriteQueue.then(async () => {
        try {
            const result = await pool.query(
                `UPDATE ${stateTable}
                 SET openapi_yaml = $1, openapi_version = openapi_version + 1, updated_at = CURRENT_TIMESTAMP
                 WHERE id = 1 AND openapi_version = $2`,
                [content, expectedVersion ?? databaseOpenApiVersion]
            );
            if (!result.rowCount) {
                const current = await pool.query(
                    `SELECT openapi_yaml, openapi_version FROM ${stateTable} WHERE id = 1`
                );
                if (current.rows.length) {
                    databaseOpenApiContent = current.rows[0].openapi_yaml;
                    databaseOpenApiVersion = Number(current.rows[0].openapi_version);
                }
                throw new StorageConflictError('A especificação foi alterada por outra solicitação. Atualize e tente novamente.');
            }
            databaseOpenApiContent = content;
            databaseOpenApiVersion = Number(expectedVersion ?? databaseOpenApiVersion) + 1;
        } catch (error) {
            if (error instanceof StorageConflictError) throw error;
            throw new StorageError('Falha ao salvar a especificação no PostgreSQL.', error);
        }
    });
    openApiWriteQueue = operation.catch(() => {});
    await operation;
}

export async function closeStorage() {
    if (!pool) return;
    await pool.end();
    pool = null;
}
