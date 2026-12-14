import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomBytes, scrypt as scryptCallback, scryptSync, timingSafeEqual } from 'node:crypto';

const scrypt = promisify(scryptCallback);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const usersFile = process.env.BUILDER_USERS_FILE
    ? path.resolve(process.env.BUILDER_USERS_FILE)
    : path.resolve(__dirname, '../data/users.json');
const sessionCookieName = '2j_doc_session';
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const loginWindowMs = 15 * 60 * 1000;
const maxLoginAttempts = 8;
const sessions = new Map();
const loginAttempts = new Map();
const dummySalt = Buffer.alloc(16);
const dummyPasswordHash = `scrypt$${dummySalt.toString('base64url')}$${scryptSync('invalid-account-password', dummySalt, 64).toString('base64url')}`;

export class AuthValidationError extends Error {
    constructor(message) {
        super(message);
        this.statusCode = 400;
    }
}

export function normalizeUsername(value) {
    const username = String(value || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
        throw new AuthValidationError('O usuário deve ter de 3 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.');
    }
    return username;
}

export function validatePassword(value) {
    if (typeof value !== 'string' || value.length < 12 || value.length > 128) {
        throw new AuthValidationError('A senha deve ter entre 12 e 128 caracteres.');
    }
}

export async function hashPassword(password) {
    validatePassword(password);
    return hashPasswordValue(password);
}

export async function hashTemporaryPassword(username) {
    normalizeUsername(username);
    return hashPasswordValue(username);
}

async function hashPasswordValue(password) {
    if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
        throw new AuthValidationError('A senha inicial precisa ter entre 1 e 128 caracteres.');
    }
    const salt = randomBytes(16);
    const hash = await scrypt(password, salt, 64);
    return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

async function passwordMatches(password, encodedHash) {
    const [algorithm, encodedSalt, encodedValue] = String(encodedHash || '').split('$');
    if (algorithm !== 'scrypt' || !encodedSalt || !encodedValue) return false;
    const salt = Buffer.from(encodedSalt, 'base64url');
    const expected = Buffer.from(encodedValue, 'base64url');
    if (salt.length !== 16 || expected.length !== 64) return false;
    const actual = await scrypt(password, salt, expected.length);
    return timingSafeEqual(actual, expected);
}

export function readUsers() {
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

export function writeUsers(users) {
    const directory = path.dirname(usersFile);
    fs.mkdirSync(directory, { recursive: true });
    const temporaryFile = `${usersFile}.${randomBytes(8).toString('hex')}.tmp`;
    fs.writeFileSync(temporaryFile, `${JSON.stringify(users, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporaryFile, usersFile);
}

export async function bootstrapAdmin(usernameInput) {
    if (readUsers().length) throw new Error('Já existem contas cadastradas; a conta inicial só pode ser criada uma vez.');
    const username = normalizeUsername(usernameInput);
    const user = {
        username,
        passwordHash: await hashPasswordValue(username),
        isAdmin: true,
        active: true,
        canEdit: true,
        groups: [],
        mustChangePassword: true,
        createdAt: new Date().toISOString()
    };
    writeUsers([user]);
    return publicUser(user);
}

function publicUser(user) {
    return {
        username: user.username,
        isAdmin: Boolean(user.isAdmin),
        active: Boolean(user.active),
        canEdit: Boolean(user.isAdmin || user.canEdit),
        mustChangePassword: Boolean(user.mustChangePassword),
        groups: Array.isArray(user.groups) ? user.groups : []
    };
}

function cookieValue(request) {
    const cookies = String(request.headers.cookie || '').split(';');
    const entry = cookies.map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(`${sessionCookieName}=`));
    const token = entry ? entry.slice(sessionCookieName.length + 1) : '';
    return /^[a-f\d]{64}$/i.test(token) ? token : '';
}

function writeSessionCookie(response, token) {
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    response.setHeader('Set-Cookie', `${sessionCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionLifetimeMs / 1000}${secure}`);
}

export function clearSessionCookie(response) {
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    response.setHeader('Set-Cookie', `${sessionCookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

export function resolveSession(request) {
    const token = cookieValue(request);
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
        sessions.delete(token);
        return null;
    }

    const user = readUsers().find((item) => item.username === session.username && item.active);
    if (!user) {
        sessions.delete(token);
        return null;
    }

    return { token, session, user: publicUser(user) };
}

function equalToken(expected, actual) {
    if (typeof actual !== 'string' || !actual) return false;
    const expectedBuffer = Buffer.from(expected);
    const actualBuffer = Buffer.from(actual);
    return expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer);
}

export function hasValidCsrfToken(context, token) {
    return Boolean(context && equalToken(context.session.csrfToken, token));
}

function loginAttemptKey(username, address) {
    return `${address || 'unknown'}|${username}`;
}

export async function authenticate(usernameInput, password, address) {
    let username;
    try {
        username = normalizeUsername(usernameInput);
    } catch {
        username = 'invalid';
    }

    const key = loginAttemptKey(username, address);
    const now = Date.now();
    let attempts = loginAttempts.get(key);
    if (attempts && attempts.resetAt <= now) {
        loginAttempts.delete(key);
        attempts = null;
    }
    if (attempts?.count >= maxLoginAttempts) {
        return { success: false, limited: true };
    }

    const users = readUsers();
    if (!users.length) return { success: false, unconfigured: true };
    const user = users.find((item) => item.username === username && item.active);
    const safePassword = typeof password === 'string' && password.length <= 128 ? password : '\0';
    const matches = await passwordMatches(safePassword, user?.passwordHash || dummyPasswordHash);
    const valid = Boolean(user && typeof password === 'string' && password.length <= 128 && matches);
    if (!valid) {
        loginAttempts.set(key, {
            count: (attempts?.count || 0) + 1,
            resetAt: attempts?.resetAt || now + loginWindowMs
        });
        return { success: false, limited: (attempts?.count || 0) + 1 >= maxLoginAttempts };
    }

    loginAttempts.delete(key);
    return { success: true, user: publicUser(user) };
}

export function startSession(response, user) {
    const token = randomBytes(32).toString('hex');
    const csrfToken = randomBytes(32).toString('base64url');
    sessions.set(token, {
        username: user.username,
        csrfToken,
        expiresAt: Date.now() + sessionLifetimeMs
    });
    writeSessionCookie(response, token);
    return { user, csrfToken };
}

export function endSession(request, response) {
    const token = cookieValue(request);
    if (token) sessions.delete(token);
    clearSessionCookie(response);
}

export function revokeUserSessions(username) {
    for (const [token, session] of sessions) {
        if (session.username === username) sessions.delete(token);
    }
}

export function revokeOtherUserSessions(username, currentToken) {
    for (const [token, session] of sessions) {
        if (session.username === username && token !== currentToken) sessions.delete(token);
    }
}

export function listPublicUsers() {
    return readUsers().map(publicUser);
}
