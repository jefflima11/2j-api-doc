import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import YAML from 'yaml';

let server;
let origin;
let temporaryDirectory;

async function request(url, { method = 'GET', body, cookie, csrfToken, redirect } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    return fetch(`${origin}${url}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(redirect ? { redirect } : {})
    });
}

async function login(username, password) {
    const response = await request('/builder/api/auth/login', {
        method: 'POST',
        body: { username, password }
    });
    const body = await response.json();
    return {
        response,
        body,
        cookie: response.headers.get('set-cookie')?.split(';')[0]
    };
}

before(async () => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), '2j-api-doc-auth-'));
    process.env.BUILDER_USERS_FILE = path.join(temporaryDirectory, 'users.json');
    process.env.BUILDER_OPENAPI_FILE = path.join(temporaryDirectory, 'openapi.yaml');
    fs.copyFileSync(path.join(process.cwd(), 'docs', 'openapi.yaml'), process.env.BUILDER_OPENAPI_FILE);
    const { bootstrapAdmin } = await import('../src/auth.js');
    await bootstrapAdmin('admin');
    const { default: app } = await import('../src/app.js');
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (server) {
        server.closeAllConnections();
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    if (temporaryDirectory) fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    delete process.env.BUILDER_USERS_FILE;
    delete process.env.BUILDER_OPENAPI_FILE;
});

test('requires login and enforces per-group access, editing and CSRF', async () => {
    const anonymousApi = await request('/builder/api/endpoints');
    assert.equal(anonymousApi.status, 401);
    const anonymousDocs = await request('/openapi.yaml', { redirect: 'manual' });
    assert.equal(anonymousDocs.status, 302);

    const adminLogin = await login('admin', 'admin');
    assert.equal(adminLogin.response.status, 200);
    assert.match(adminLogin.response.headers.get('set-cookie'), /HttpOnly/);
    assert.match(adminLogin.response.headers.get('set-cookie'), /SameSite=Lax/);
    const adminCookie = adminLogin.cookie;
    const adminCsrf = adminLogin.body.csrfToken;
    assert.equal(adminLogin.body.user.mustChangePassword, true);

    const forcedPasswordChange = await request('/builder/api/endpoints', { cookie: adminCookie });
    assert.equal(forcedPasswordChange.status, 403);
    assert.equal((await forcedPasswordChange.json()).code, 'PASSWORD_CHANGE_REQUIRED');

    const adminPasswordChange = await request('/builder/api/auth/password', {
        method: 'POST',
        cookie: adminCookie,
        csrfToken: adminCsrf,
        body: { newPassword: 'Test-admin-password-123!' }
    });
    assert.equal(adminPasswordChange.status, 200);

    const missingCsrf = await request('/builder/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        body: {
            username: 'reader',
            canEdit: false,
            groups: ['Configurações']
        }
    });
    assert.equal(missingCsrf.status, 403);

    const adminEndpointsResponse = await request('/builder/api/endpoints', { cookie: adminCookie });
    const adminEndpoints = await adminEndpointsResponse.json();
    const restrictedEndpoint = adminEndpoints.find((endpoint) => endpoint.tag !== 'Configurações');
    assert.ok(restrictedEndpoint);
    const exampleEndpoint = adminEndpoints.find((endpoint) => endpoint.tag === 'Configurações');
    assert.ok(exampleEndpoint);

    const jsonRoutePath = '/builder-json-editor-test/{id}';
    const defaultBody = {
        name: 'sample',
        active: true,
        settings: { retries: 2 },
        items: [{ id: 7 }, 'mixed'],
        note: null
    };
    const createJsonRoute = await request('/builder/api/endpoint', {
        method: 'POST',
        cookie: adminCookie,
        csrfToken: adminCsrf,
        body: {
            method: 'post',
            path: jsonRoutePath,
            summary: 'JSON editor test',
            tag: 'Configurações',
            parameters: [{ name: 'filter', in: 'query', type: 'integer', required: true, description: 'Filter value' }],
            requestBody: {
                enabled: true,
                required: true,
                json: JSON.stringify(defaultBody)
            }
        }
    });
    assert.equal(createJsonRoute.status, 200);

    const updateJsonRoute = await request('/builder/api/endpoint', {
        method: 'PUT',
        cookie: adminCookie,
        csrfToken: adminCsrf,
        body: {
            oldPath: jsonRoutePath,
            oldMethod: 'post',
            method: 'post',
            path: jsonRoutePath,
            summary: 'JSON editor test',
            tag: 'Configurações',
            requestBody: {
                enabled: true,
                required: true,
                json: JSON.stringify(defaultBody)
            }
        }
    });
    assert.equal(updateJsonRoute.status, 200);

    const jsonRouteResponse = await request(
        `/builder/api/endpoint?path=${encodeURIComponent(jsonRoutePath)}&method=post`,
        { cookie: adminCookie }
    );
    const jsonRouteOperation = (await jsonRouteResponse.json()).operation;
    assert.deepEqual(jsonRouteOperation.requestBody.content['application/json'].example, defaultBody);
    assert.equal(jsonRouteOperation.requestBody.content['application/json'].schema.properties.settings.properties.retries.type, 'integer');
    assert.deepEqual(jsonRouteOperation.requestBody.content['application/json'].schema.properties.note, {});
    assert.equal(
        jsonRouteOperation.requestBody.content['application/json'].schema.properties.items.items.oneOf.length,
        2
    );
    const filterParameter = jsonRouteOperation.parameters.find((parameter) => parameter.name === 'filter');
    const pathParameter = jsonRouteOperation.parameters.find((parameter) => parameter.name === 'id');
    assert.equal(filterParameter.in, 'query');
    assert.equal(filterParameter.schema.type, 'integer');
    assert.equal(filterParameter.required, true);
    assert.equal(pathParameter.in, 'path');
    assert.equal(pathParameter.required, true);

    const invalidJsonRoute = await request('/builder/api/endpoint', {
        method: 'POST',
        cookie: adminCookie,
        csrfToken: adminCsrf,
        body: {
            method: 'post',
            path: '/builder-json-editor-invalid',
            summary: 'Invalid JSON body',
            tag: 'Configurações',
            requestBody: { enabled: true, json: '{"broken":}' }
        }
    });
    assert.equal(invalidJsonRoute.status, 400);
    assert.match((await invalidJsonRoute.json()).message, /JSON válido/);

    const saveExample = await request('/builder/api/endpoint/example', {
        method: 'PUT',
        cookie: adminCookie,
        csrfToken: adminCsrf,
        body: {
            path: exampleEndpoint.path,
            method: exampleEndpoint.method,
            example: 'POST {{baseUrl}}/settings\n\n{"enabled": true}'
        }
    });
    assert.equal(saveExample.status, 200);
    const savedOperationResponse = await request(
        `/builder/api/endpoint?path=${encodeURIComponent(exampleEndpoint.path)}&method=${encodeURIComponent(exampleEndpoint.method)}`,
        { cookie: adminCookie }
    );
    const savedOperation = await savedOperationResponse.json();
    assert.equal(savedOperation.operation['x-builder-example'], 'POST {{baseUrl}}/settings\n\n{"enabled": true}');

    const docsMarkdown = '# Configurações\n\nUse **esta rota** para consultar as configurações.\n\n<script>alert(1)</script>\n\n[link inseguro](javascript:alert(1))';
    const saveDocs = await request('/builder/api/endpoint/docs', {
        method: 'PUT',
        cookie: adminCookie,
        csrfToken: adminCsrf,
        body: {
            path: exampleEndpoint.path,
            method: exampleEndpoint.method,
            docs: docsMarkdown
        }
    });
    assert.equal(saveDocs.status, 200);
    const savedDocsResult = await saveDocs.json();
    assert.match(savedDocsResult.html, /<h1>Configurações<\/h1>/);
    assert.match(savedDocsResult.html, /<strong>esta rota<\/strong>/);
    assert.match(savedDocsResult.html, /&lt;script&gt;/);
    assert.doesNotMatch(savedDocsResult.html, /<script\b/i);
    assert.doesNotMatch(savedDocsResult.html, /href=["']javascript:/i);
    const savedDocsResponse = await request(
        `/builder/api/endpoint?path=${encodeURIComponent(exampleEndpoint.path)}&method=${encodeURIComponent(exampleEndpoint.method)}`,
        { cookie: adminCookie }
    );
    const savedDocsOperation = await savedDocsResponse.json();
    assert.equal(savedDocsOperation.operation['x-builder-docs'], docsMarkdown);
    assert.match(savedDocsOperation.docsHtml, /<h1>Configurações<\/h1>/);

    const createUser = await request('/builder/api/admin/users', {
        method: 'POST',
        cookie: adminCookie,
        csrfToken: adminCsrf,
        body: {
            username: 'reader',
            canEdit: false,
            groups: ['Configurações']
        }
    });
    assert.equal(createUser.status, 201);

    const listedUsers = await request('/builder/api/admin/users', { cookie: adminCookie });
    const userData = await listedUsers.json();
    assert.equal(userData.users.some((user) => 'passwordHash' in user), false);

    const readerLogin = await login('reader', 'reader');
    assert.equal(readerLogin.response.status, 200);
    const readerCookie = readerLogin.cookie;
    const readerCsrf = readerLogin.body.csrfToken;
    assert.equal(readerLogin.body.user.mustChangePassword, true);

    const blockedUntilPasswordChanged = await request('/builder/api/endpoints', { cookie: readerCookie });
    assert.equal(blockedUntilPasswordChanged.status, 403);

    const readerPasswordChange = await request('/builder/api/auth/password', {
        method: 'POST',
        cookie: readerCookie,
        csrfToken: readerCsrf,
        body: { newPassword: 'Test-reader-password-123!' }
    });
    assert.equal(readerPasswordChange.status, 200);

    const forbiddenExampleEdit = await request('/builder/api/endpoint/example', {
        method: 'PUT',
        cookie: readerCookie,
        csrfToken: readerCsrf,
        body: {
            path: exampleEndpoint.path,
            method: exampleEndpoint.method,
            example: 'Unauthorized update'
        }
    });
    assert.equal(forbiddenExampleEdit.status, 403);

    const forbiddenDocsEdit = await request('/builder/api/endpoint/docs', {
        method: 'PUT',
        cookie: readerCookie,
        csrfToken: readerCsrf,
        body: {
            path: exampleEndpoint.path,
            method: exampleEndpoint.method,
            docs: 'Alteração não autorizada'
        }
    });
    assert.equal(forbiddenDocsEdit.status, 403);

    const readerEndpointsResponse = await request('/builder/api/endpoints', { cookie: readerCookie });
    const readerEndpoints = await readerEndpointsResponse.json();
    assert.ok(readerEndpoints.length > 0);
    assert.ok(readerEndpoints.every((endpoint) => endpoint.tag === 'Configurações'));
    const readerDocsResponse = await request(
        `/builder/api/endpoint?path=${encodeURIComponent(exampleEndpoint.path)}&method=${encodeURIComponent(exampleEndpoint.method)}`,
        { cookie: readerCookie }
    );
    const readerDocsOperation = await readerDocsResponse.json();
    assert.equal(readerDocsOperation.operation['x-builder-docs'], docsMarkdown);
    assert.match(readerDocsOperation.docsHtml, /<strong>esta rota<\/strong>/);
    assert.doesNotMatch(readerDocsOperation.docsHtml, /<script\b/i);

    const deniedEndpoint = await request(
        `/builder/api/endpoint?path=${encodeURIComponent(restrictedEndpoint.path)}&method=${encodeURIComponent(restrictedEndpoint.method)}`,
        { cookie: readerCookie }
    );
    assert.equal(deniedEndpoint.status, 404);

    const forbiddenEdit = await request('/builder/api/endpoint', {
        method: 'POST',
        cookie: readerCookie,
        csrfToken: readerCsrf,
        body: { tag: 'Configurações' }
    });
    assert.equal(forbiddenEdit.status, 403);

    const forbiddenEditor = await request('/editor', { cookie: readerCookie, redirect: 'manual' });
    assert.equal(forbiddenEditor.status, 403);

    const filteredDocumentResponse = await request('/openapi.yaml', { cookie: readerCookie });
    const filteredDocument = YAML.parse(await filteredDocumentResponse.text());
    for (const pathItem of Object.values(filteredDocument.paths)) {
        for (const [method, operation] of Object.entries(pathItem)) {
            if (['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'].includes(method)) {
                assert.ok(operation.tags?.includes('Configurações'));
            }
        }
    }

    const logout = await request('/builder/api/auth/logout', {
        method: 'POST',
        cookie: readerCookie,
        csrfToken: readerCsrf
    });
    assert.equal(logout.status, 200);
    const afterLogout = await request('/builder/api/endpoints', { cookie: readerCookie });
    assert.equal(afterLogout.status, 401);

    const wrongPassword = await login('admin', 'wrong password');
    assert.equal(wrongPassword.response.status, 401);
});
