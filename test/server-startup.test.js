import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForConfiguredSession(child, url) {
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { errors += chunk.toString(); });

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`Server exited before becoming ready.\n${output}\n${errors}`);
        }
        try {
            const response = await fetch(url);
            if (response.ok) return response.json();
        } catch {
            // The server may not have started listening yet.
        }
        await delay(100);
    }
    throw new Error(`Server did not become ready in time.\n${output}\n${errors}`);
}

test('bootstraps the initial admin and OpenAPI file from Render environment settings', async () => {
    const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), '2j-api-doc-startup-'));
    const usersFile = path.join(temporaryDirectory, 'users.json');
    const openApiFile = path.join(temporaryDirectory, 'openapi.yaml');
    const portServer = await new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close((error) => error ? reject(error) : resolve(port));
        });
    });
    const childEnvironment = { ...process.env };
    delete childEnvironment.DATABASE_URL;
    Object.assign(childEnvironment, {
        NODE_ENV: 'production',
        PORT: String(portServer),
        BUILDER_ADMIN_USERNAME: 'render-admin',
        BUILDER_USERS_FILE: usersFile,
        BUILDER_OPENAPI_FILE: openApiFile
    });
    const child = spawn(process.execPath, ['src/server.js'], {
        cwd: projectRoot,
        env: childEnvironment,
        stdio: ['ignore', 'pipe', 'pipe']
    });

    try {
        const session = await waitForConfiguredSession(
            child,
            `http://127.0.0.1:${portServer}/builder/api/auth/session`
        );
        assert.equal(session.configured, true);

        const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
        assert.equal(users.length, 1);
        assert.equal(users[0].username, 'render-admin');
        assert.equal(users[0].mustChangePassword, true);

        const sourceOpenApi = fs.readFileSync(path.join(projectRoot, 'docs', 'openapi.yaml'));
        assert.deepEqual(fs.readFileSync(openApiFile), sourceOpenApi);
    } finally {
        if (child.exitCode === null) {
            child.kill();
            await new Promise((resolve) => child.once('exit', resolve));
        }
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
});
