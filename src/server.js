import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from './app.js';
import { bootstrapAdmin, readUsers } from './auth.js';
import { closeStorage, initializeStorage, usesDatabase } from './storage.js';

const PORT = process.env.PORT || 4021;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let httpServer;

function initializeOpenApiFile() {
    if (!process.env.BUILDER_OPENAPI_FILE) return;

    const targetPath = path.resolve(process.env.BUILDER_OPENAPI_FILE);
    if (fs.existsSync(targetPath)) return;

    const sourcePath = path.resolve(__dirname, '../docs/openapi.yaml');
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(sourcePath, targetPath);
}

async function initializeAdmin() {
    if ((await readUsers()).length > 0) return;

    const username = process.env.BUILDER_ADMIN_USERNAME;
    if (!username) {
        if (process.env.NODE_ENV === 'production') {
            throw new Error('BUILDER_ADMIN_USERNAME deve ser definido para criar a conta inicial.');
        }
        console.warn('Acesso ainda não configurado. Defina BUILDER_ADMIN_USERNAME ou execute npm run auth:bootstrap.');
        return;
    }

    await bootstrapAdmin(username);
    console.log('Conta administradora inicial criada. A senha temporária é o nome de usuário e deve ser alterada no primeiro acesso.');
}

async function startServer() {
    await initializeStorage();
    if (!usesDatabase()) initializeOpenApiFile();
    await initializeAdmin();

    httpServer = app.listen(PORT, () => {
        console.log('\n2J Systems | API Documentation');
        console.log('-----------------------------------');
        console.log(`Home:           http://localhost:${PORT}`);
        console.log('-----------------------------------\n');
    });
}

async function shutdown() {
    if (!httpServer) return;
    httpServer.close(async (error) => {
        if (error) {
            console.error('Não foi possível encerrar o servidor corretamente:', error);
            process.exitCode = 1;
        }
        try {
            await closeStorage();
        } catch (closeError) {
            console.error('Não foi possível encerrar a conexão com PostgreSQL:', closeError);
            process.exitCode = 1;
        }
    });
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

startServer().catch((error) => {
    console.error('Não foi possível iniciar o servidor:', error);
    process.exitCode = 1;
});
