import express from 'express';
import path from 'node:path';
import MarkdownIt from 'markdown-it';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readOpenApiDocument, writeOpenApiDocument } from '../storage.js';
import {
    authenticate,
    AuthValidationError,
    endSession,
    hashPassword,
    hashTemporaryPassword,
    listPublicUsers,
    normalizeUsername,
    readUsers,
    resolveSession,
    revokeOtherUserSessions,
    revokeUserSessions,
    startSession,
    validatePassword,
    writeUsers
} from '../auth.js';

const router = express.Router();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverSessionId = randomUUID();
const markdown = new MarkdownIt({ html: false, linkify: false, typographer: false });

const readDocument = readOpenApiDocument;
const writeDocument = writeOpenApiDocument;

function operationGroup(operation) {
    return operation?.tags?.[0] || 'Geral';
}

function canAccessGroup(user, group) {
    return user.isAdmin || user.groups.includes(group);
}

function canEditGroup(user, group) {
    return user.isAdmin || (user.canEdit && user.groups.includes(group));
}

function availableGroups(document) {
    const groups = new Set((document.tags || []).map((tag) => tag.name).filter(Boolean));
    for (const pathItem of Object.values(document.paths || {})) {
        for (const [method, operation] of Object.entries(pathItem || {})) {
            if (['get','post','put','patch','delete','options','head'].includes(method.toLowerCase())) {
                groups.add(operationGroup(operation));
            }
        }
    }
    return [...groups].sort((a, b) => a.localeCompare(b));
}

function validateGroups(groups, document) {
    if (!Array.isArray(groups) || groups.some((group) => typeof group !== 'string')) {
        throw new AuthValidationError('Selecione grupos válidos para a conta.');
    }
    const allowed = new Set(availableGroups(document));
    const uniqueGroups = [...new Set(groups)];
    if (uniqueGroups.some((group) => !allowed.has(group))) {
        throw new AuthValidationError('Um ou mais grupos selecionados não existem.');
    }
    return uniqueGroups;
}

function adminOnly(req, res, next) {
    if (!req.user?.isAdmin) {
        return res.status(403).json({ success: false, message: 'Apenas o administrador pode realizar esta operação.' });
    }
    next();
}

function sendAccountError(res, error) {
    if ([400, 409].includes(error.statusCode)) {
        return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    console.error(error);
    return res.status(500).json({ success: false, message: 'Não foi possível atualizar as contas.' });
}

function sendDocumentError(res, error, fallbackMessage) {
    const status = error.statusCode || 400;
    return res.status(status).json({
        success: false,
        message: status >= 500 ? fallbackMessage : error.message
    });
}

function authConfigForOperation(operation, schemes = {}) {
    if (operation['x-builder-auth']) return operation['x-builder-auth'];
    const schemeName = Object.keys(operation.security?.[0] || {})[0];
    if (!schemeName) return { type: 'none' };
    const scheme = schemes[schemeName] || {};
    if (scheme.type === 'apiKey') return { type: 'apiKey', name: scheme.name, in: scheme.in };
    if (scheme.type === 'http' && scheme.scheme === 'basic') return { type: 'basic' };
    return { type: 'bearer' };
}

function applyAuthConfig(document, operation, auth, method, routePath) {
    const type = ['none', 'bearer', 'basic', 'apiKey'].includes(auth?.type) ? auth.type : 'none';
    const securitySchemes = (document.components ??= {}).securitySchemes ??= {};
    if (type === 'none') {
        operation.security = [];
        operation['x-builder-auth'] = { type };
        return;
    }

    let schemeName;
    if (type === 'bearer') {
        schemeName = 'BearerAuth';
        securitySchemes[schemeName] = { type: 'http', scheme: 'bearer' };
    } else if (type === 'basic') {
        schemeName = 'BasicAuth';
        securitySchemes[schemeName] = { type: 'http', scheme: 'basic' };
    } else {
        const keyName = String(auth.name || '').trim();
        const keyLocation = auth.in === 'query' ? 'query' : 'header';
        if (!keyName) throw new Error('Informe o nome do header ou parâmetro da API Key.');
        schemeName = `BuilderApiKey_${method}_${routePath}`.replace(/[^\w]/g, '_');
        securitySchemes[schemeName] = { type: 'apiKey', name: keyName, in: keyLocation };
        operation['x-builder-auth'] = { type, name: keyName, in: keyLocation };
    }
    if (type !== 'apiKey') operation['x-builder-auth'] = { type };
    operation.security = [{ [schemeName]: [] }];
}

function operationFromBody(body, existing = {}, document) {
    const method = String(body.method || '').toLowerCase();
    const routePath = String(body.path || '').trim();
    const summary = String(body.summary || '').trim();
    const tag = String(body.tag || 'Geral').trim();
    if (body.example !== undefined && typeof body.example !== 'string') {
        throw new Error('O exemplo da requisição deve ser um texto.');
    }
    const example = body.example || '';

    if (!['get', 'post', 'put', 'patch', 'delete', 'options', 'head'].includes(method)) {
        throw new Error('Método HTTP inválido.');
    }
    if (!routePath.startsWith('/')) throw new Error('A rota deve começar com /.');
    if (!summary) throw new Error('Informe o resumo da operação.');
    if (example.length > 20000) throw new Error('O exemplo da requisição não pode ultrapassar 20.000 caracteres.');

    const responsesInput = Array.isArray(body.responses) ? body.responses : [];

    // Começa com a operação existente para preservar campos não editados pelo formulário.
    const operation = { ...existing };
    operation.tags = [tag];
    operation.summary = summary;
    operation.description = String(body.description || '').trim() || undefined;
    operation['x-builder-remember-values'] = Boolean(body.rememberValues);
    operation['x-builder-example'] = example.trim() || undefined;
    applyAuthConfig(document, operation, body.auth, method, routePath);
    const parameters = Array.isArray(body.parameters)
        ? body.parameters.filter(p => String(p.name || '').trim()).map(p => ({
            name: String(p.name).trim(),
            in: p.in || 'query',
            required: Boolean(p.required),
            ...(p.description ? { description: String(p.description).trim() } : {}),
            schema: { ...(p.schema || {}), type: p.type || p.schema?.type || 'string' }
        }))
        : Array.isArray(existing.parameters) ? existing.parameters : [];
    const pathParameterNames = [...new Set(
        [...routePath.matchAll(/\{([^{}]+)\}/g)].map((match) => match[1])
    )];
    const pathParameters = pathParameterNames.map((name) => {
        const existingParameter = parameters.find((parameter) => parameter.in === 'path' && parameter.name === name);
        return existingParameter
            ? { ...existingParameter, required: true }
            : { name, in: 'path', required: true, schema: { type: 'string' } };
    });
    operation.parameters = [
        ...parameters.filter((parameter) => parameter.in !== 'path'),
        ...pathParameters
    ];

    if (body.requestBody?.enabled) {
        const rawJson = body.requestBody.json;
        if (typeof rawJson === 'string') {
            let example;
            try {
                example = JSON.parse(rawJson);
            } catch {
                throw new Error('O corpo da rota precisa conter um JSON válido.');
            }
            operation.requestBody = {
                required: Boolean(body.requestBody.required),
                content: {
                    'application/json': {
                        schema: schemaFromJson(example),
                        example
                    }
                }
            };
        } else if (Array.isArray(body.requestBody.properties)) {
            const properties = {};
            const required = [];
            for (const p of body.requestBody.properties) {
                const name = String(p.name || '').trim();
                if (!name) continue;
                properties[name] = {
                    type: p.type || 'string',
                    ...(p.description ? { description: String(p.description).trim() } : {})
                };
                if (p.required) required.push(name);
            }
            operation.requestBody = {
                required: Boolean(body.requestBody.required),
                content: {
                    'application/json': {
                        schema: { type: 'object', properties, ...(required.length ? { required } : {}) }
                    }
                }
            };
        } else {
            throw new Error('Informe um JSON válido para o corpo da rota.');
        }
    } else delete operation.requestBody;

    const responses = {};
    for (const r of responsesInput) {
        const status = String(r.status || '').trim();
        if (/^[1-5]\d\d$/.test(status)) {
            responses[status] = { description: String(r.description || 'Resposta da operação.').trim() };
        }
    }
    if (Object.keys(responses).length) operation.responses = responses;
    else if (!operation.responses || !Object.keys(operation.responses).length) {
        operation.responses = { '200': { description: 'Requisição realizada com sucesso.' } };
    }

    // Remover undefined sem afetar o restante do documento.
    if (operation.description === undefined) delete operation.description;
    if (operation['x-builder-example'] === undefined) delete operation['x-builder-example'];
    return { method, routePath, tag, operation };
}

function schemaFromJson(value) {
    if (value === null) return {};
    if (Array.isArray(value)) {
        const itemSchemas = [...new Set(value.map((item) => JSON.stringify(schemaFromJson(item))))]
            .map((schema) => JSON.parse(schema));
        return {
            type: 'array',
            items: itemSchemas.length > 1 ? { oneOf: itemSchemas } : itemSchemas[0] || {}
        };
    }
    if (typeof value === 'object') {
        return {
            type: 'object',
            properties: Object.fromEntries(
                Object.entries(value).map(([name, property]) => [name, schemaFromJson(property)])
            )
        };
    }
    if (typeof value === 'number') return { type: Number.isInteger(value) ? 'integer' : 'number' };
    return { type: typeof value };
}

router.get('/', (req, res) => {
    res.sendFile(path.resolve(__dirname, '../../public/builder.html'));
});

router.get('/builder.css', (req, res) => {
    res.sendFile(path.resolve(__dirname, '../../public/builder.css'));
});

router.get('/builder.js', (req, res) => {
    res.sendFile(path.resolve(__dirname, '../../public/builder.js'));
});

router.get('/api/auth/session', async (req, res) => {
    try {
        const context = await resolveSession(req);
        const configured = (await readUsers()).length > 0;
        res.set('Cache-Control', 'no-store');
        res.json({
            configured,
            authenticated: Boolean(context),
            ...(context ? { user: context.user, csrfToken: context.session.csrfToken } : {})
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Não foi possível verificar a sessão.' });
    }
});

router.post('/api/auth/login', async (req, res) => {
    try {
        const result = await authenticate(req.body?.username, req.body?.password, req.ip);
        res.set('Cache-Control', 'no-store');
        if (!result.success) {
            if (result.unconfigured) {
                return res.status(503).json({
                    success: false,
                    configured: false,
                    message: 'Acesso ainda não configurado. Execute npm run auth:bootstrap no servidor.'
                });
            }
            if (result.limited) {
                return res.status(429).json({ success: false, message: 'Muitas tentativas. Aguarde 15 minutos e tente novamente.' });
            }
            return res.status(401).json({ success: false, message: 'Usuário ou senha inválidos.' });
        }
        res.json({ success: true, ...startSession(res, result.user) });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: 'Não foi possível autenticar.' });
    }
});

router.post('/api/auth/logout', (req, res) => {
    endSession(req, res);
    res.set('Cache-Control', 'no-store');
    res.json({ success: true });
});

router.use('/api', (req, res, next) => {
    if (!req.user) return res.status(401).json({ success: false, message: 'Faça login para continuar.' });
    next();
});

router.post('/api/auth/password', async (req, res) => {
    try {
        const newPassword = req.body?.newPassword;
        validatePassword(newPassword);
        const users = await readUsers();
        const user = users.find((item) => item.username === req.user.username && item.active);
        if (!user) return res.status(401).json({ success: false, message: 'A conta não está mais ativa.' });
        user.passwordHash = await hashPassword(newPassword);
        user.mustChangePassword = false;
        await writeUsers(users);
        revokeOtherUserSessions(user.username, req.authContext.token);
        res.set('Cache-Control', 'no-store');
        res.json({ success: true });
    } catch (error) {
        sendAccountError(res, error);
    }
});

router.get('/api/admin/users', adminOnly, async (req, res) => {
    try {
        res.json({
            users: await listPublicUsers(),
            groups: availableGroups(await readDocument())
        });
    } catch (error) {
        sendAccountError(res, error);
    }
});

router.put('/api/endpoint/example', adminOnly, async (req, res) => {
    try {
        const routePath = typeof req.body?.path === 'string' ? req.body.path : '';
        const method = typeof req.body?.method === 'string' ? req.body.method.toLowerCase() : '';
        const example = req.body?.example;
        if (!routePath.startsWith('/') || !['get','post','put','patch','delete','options','head'].includes(method)) {
            return res.status(400).json({ success: false, message: 'Informe uma rota válida para o exemplo.' });
        }
        if (typeof example !== 'string' || example.length > 20000) {
            return res.status(400).json({ success: false, message: 'O exemplo deve ser um texto de até 20.000 caracteres.' });
        }

        const document = await readDocument();
        const operation = document.paths?.[routePath]?.[method];
        if (!operation) return res.status(404).json({ success: false, message: 'Endpoint não encontrado.' });
        const normalizedExample = example.trim();
        if (normalizedExample) operation['x-builder-example'] = normalizedExample;
        else delete operation['x-builder-example'];
        await writeDocument(document);
        res.json({ success: true });
    } catch (error) {
        console.error(error);
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            message: status === 409 ? error.message : 'Não foi possível salvar o exemplo da rota.'
        });
    }
});

router.put('/api/endpoint/docs', adminOnly, async (req, res) => {
    try {
        const routePath = typeof req.body?.path === 'string' ? req.body.path : '';
        const method = typeof req.body?.method === 'string' ? req.body.method.toLowerCase() : '';
        const docs = req.body?.docs;
        if (!routePath.startsWith('/') || !['get','post','put','patch','delete','options','head'].includes(method)) {
            return res.status(400).json({ success: false, message: 'Informe uma rota válida para a documentação.' });
        }
        if (typeof docs !== 'string' || docs.length > 20000) {
            return res.status(400).json({ success: false, message: 'A documentação deve ser um texto de até 20.000 caracteres.' });
        }

        const document = await readDocument();
        const operation = document.paths?.[routePath]?.[method];
        if (!operation) return res.status(404).json({ success: false, message: 'Endpoint não encontrado.' });
        const normalizedDocs = docs.trim();
        if (normalizedDocs) operation['x-builder-docs'] = normalizedDocs;
        else delete operation['x-builder-docs'];
        await writeDocument(document);
        const savedDocs = normalizedDocs || String(operation.description || '').trim();
        res.json({ success: true, html: markdown.render(savedDocs) });
    } catch (error) {
        console.error(error);
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            message: status === 409 ? error.message : 'Não foi possível salvar a documentação da rota.'
        });
    }
});

router.post('/api/admin/users', adminOnly, async (req, res) => {
    try {
        const username = normalizeUsername(req.body?.username);
        if (typeof req.body?.canEdit !== 'boolean') throw new AuthValidationError('Informe se a conta pode editar rotas.');
        const document = await readDocument();
        const groups = validateGroups(req.body?.groups, document);
        const users = await readUsers();
        if (users.some((user) => user.username === username)) {
            return res.status(409).json({ success: false, message: 'Esse usuário já existe.' });
        }
        users.push({
            username,
            passwordHash: await hashTemporaryPassword(username),
            isAdmin: false,
            active: true,
            canEdit: req.body.canEdit,
            groups,
            mustChangePassword: true,
            createdAt: new Date().toISOString()
        });
        await writeUsers(users);
        res.status(201).json({ success: true });
    } catch (error) {
        sendAccountError(res, error);
    }
});

router.put('/api/admin/users/:username', adminOnly, async (req, res) => {
    try {
        const username = normalizeUsername(req.params.username);
        const users = await readUsers();
        const target = users.find((user) => user.username === username);
        if (!target) return res.status(404).json({ success: false, message: 'Conta não encontrada.' });

        let changed = false;
        if (req.body?.password !== undefined && req.body.password !== '') {
            validatePassword(req.body.password);
            target.passwordHash = await hashPassword(req.body.password);
            target.mustChangePassword = true;
            changed = true;
        }
        if (target.isAdmin) {
            if (username !== req.user.username) {
                throw new AuthValidationError('A conta administradora só pode ser alterada pelo próprio administrador.');
            }
            if (req.body?.groups !== undefined || req.body?.canEdit !== undefined || req.body?.active !== undefined) {
                throw new AuthValidationError('As permissões da conta administradora não podem ser reduzidas por esta tela.');
            }
        } else {
            const document = await readDocument();
            target.groups = validateGroups(req.body?.groups, document);
            if (typeof req.body?.canEdit !== 'boolean' || typeof req.body?.active !== 'boolean') {
                throw new AuthValidationError('Informe as permissões e o estado da conta.');
            }
            target.canEdit = req.body.canEdit;
            target.active = req.body.active;
            changed = true;
        }

        if (!changed) return res.json({ success: true });
        await writeUsers(users);
        revokeUserSessions(username);
        res.json({ success: true });
    } catch (error) {
        sendAccountError(res, error);
    }
});

router.delete('/api/admin/users/:username', adminOnly, async (req, res) => {
    try {
        const username = normalizeUsername(req.params.username);
        if (username === req.user.username) {
            return res.status(400).json({ success: false, message: 'Não é possível excluir a própria conta.' });
        }
        const users = await readUsers();
        const target = users.find((user) => user.username === username);
        if (!target) return res.status(404).json({ success: false, message: 'Conta não encontrada.' });
        if (target.isAdmin) return res.status(400).json({ success: false, message: 'A conta administradora não pode ser excluída.' });
        await writeUsers(users.filter((user) => user.username !== username));
        revokeUserSessions(username);
        res.json({ success: true });
    } catch (error) {
        sendAccountError(res, error);
    }
});

// Lista todas as operações definidas no OpenAPI.
router.get('/api/endpoints', async (req, res) => {
    try {
        const document = await readDocument();
        const endpoints = [];
        for (const [routePath, pathItem] of Object.entries(document.paths)) {
            for (const [method, operation] of Object.entries(pathItem || {})) {
                if (!['get','post','put','patch','delete','options','head'].includes(method.toLowerCase())) continue;
                const tag = operationGroup(operation);
                if (!canAccessGroup(req.user, tag)) continue;
                endpoints.push({
                    path: routePath,
                    method: method.toUpperCase(),
                    summary: operation?.summary || '',
                    tag
                });
            }
        }
        endpoints.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
        res.json(endpoints);
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

router.get('/api/environments', async (req, res) => {
    try {
        const document = await readDocument();
        res.json(document.servers || []);
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

router.put('/api/environments', async (req, res) => {
    try {
        if (!req.user.isAdmin) return res.status(403).json({ success: false, message: 'Apenas administradores podem alterar ambientes.' });
        const servers = req.body?.servers;
        if (!Array.isArray(servers) || servers.length === 0) {
            return res.status(400).json({ success: false, message: 'Informe ao menos um ambiente.' });
        }

        const urls = new Set();
        const normalizedServers = servers.map((environment) => {
            if (!environment || typeof environment !== 'object' || Array.isArray(environment)) {
                throw new Error('Cada ambiente precisa ter uma descrição e uma URL.');
            }
            const url = typeof environment.url === 'string' ? environment.url.trim() : '';
            const description = typeof environment.description === 'string' ? environment.description.trim() : '';
            if (!url || !description) throw new Error('Cada ambiente precisa ter uma descrição e uma URL.');

            let parsedUrl;
            try {
                parsedUrl = new URL(url);
            } catch {
                throw new Error('Informe uma URL absoluta e válida para cada ambiente.');
            }
            if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
                throw new Error('A URL do ambiente deve usar HTTP ou HTTPS e não pode conter credenciais.');
            }

            const normalizedUrl = parsedUrl.href.replace(/\/+$/, '');
            if (urls.has(normalizedUrl)) throw new Error('Não é possível cadastrar URLs de ambiente duplicadas.');
            urls.add(normalizedUrl);
            return { ...environment, url, description };
        });

        const document = await readDocument();
        document.servers = normalizedServers;
        await writeDocument(document);
        res.json({ success: true, servers: normalizedServers });
    } catch (error) {
        sendDocumentError(res, error, 'Não foi possível salvar os ambientes.');
    }
});

router.get('/api/session', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ id: serverSessionId });
});

// Carrega uma operação específica para edição.
router.get('/api/endpoint', async (req, res) => {
    try {
        const { path: routePath, method } = req.query;
        const document = await readDocument();
        const operation = document.paths?.[routePath]?.[String(method || '').toLowerCase()];
        if (!operation) return res.status(404).json({ success: false, message: 'Endpoint não encontrado.' });
        if (!canAccessGroup(req.user, operationGroup(operation))) {
            return res.status(404).json({ success: false, message: 'Endpoint não encontrado.' });
        }
        res.json({
            path: routePath,
            method: String(method).toUpperCase(),
            operation,
            servers: document.servers || [],
            auth: authConfigForOperation(operation, document.components?.securitySchemes),
            docsHtml: markdown.render(String(operation['x-builder-docs'] ?? operation.description ?? ''))
        });
    } catch (error) {
        res.status(error.statusCode || 400).json({ success: false, message: error.message });
    }
});

// Cria uma nova operação.
router.post('/api/endpoint', async (req, res) => {
    try {
        const document = await readDocument();
        const requestedGroup = String(req.body?.tag || 'Geral').trim();
        if (!canEditGroup(req.user, requestedGroup)) {
            return res.status(403).json({ success: false, message: 'Sua conta não pode criar rotas neste grupo.' });
        }
        const { method, routePath, tag, operation } = operationFromBody(req.body, {}, document);
        document.paths[routePath] ??= {};
        if (document.paths[routePath][method]) {
            return res.status(409).json({ success: false, message: `A operação ${method.toUpperCase()} ${routePath} já existe.` });
        }
        document.paths[routePath][method] = operation;
        if (!document.tags.some(t => t.name === tag)) document.tags.push({ name: tag });
        await writeDocument(document);
        res.json({ success: true, message: `${method.toUpperCase()} ${routePath} criada.` });
    } catch (error) {
        sendDocumentError(res, error, 'Não foi possível criar a rota.');
    }
});

// Atualiza operação existente, preservando campos não representados no formulário.
router.put('/api/endpoint', async (req, res) => {
    try {
        const document = await readDocument();
        const oldPath = String(req.body.oldPath || '').trim();
        const oldMethod = String(req.body.oldMethod || '').toLowerCase();
        const existing = document.paths?.[oldPath]?.[oldMethod];
        if (!existing) return res.status(404).json({ success: false, message: 'Endpoint original não encontrado.' });
        if (!canEditGroup(req.user, operationGroup(existing))) {
            return res.status(403).json({ success: false, message: 'Sua conta não pode editar esta rota.' });
        }

        const { method, routePath, tag, operation } = operationFromBody(req.body, existing, document);
        if (!canEditGroup(req.user, tag)) {
            return res.status(403).json({ success: false, message: 'Sua conta não pode mover esta rota para outro grupo.' });
        }
        if ((oldPath !== routePath || oldMethod !== method) && document.paths?.[routePath]?.[method]) {
            return res.status(409).json({ success: false, message: `Já existe ${method.toUpperCase()} ${routePath}.` });
        }

        delete document.paths[oldPath][oldMethod];
        if (!Object.keys(document.paths[oldPath]).length) delete document.paths[oldPath];
        document.paths[routePath] ??= {};
        document.paths[routePath][method] = operation;
        if (!document.tags.some(t => t.name === tag)) document.tags.push({ name: tag });
        await writeDocument(document);
        res.json({ success: true, message: `${method.toUpperCase()} ${routePath} atualizada.` });
    } catch (error) {
        sendDocumentError(res, error, 'Não foi possível atualizar a rota.');
    }
});

// Exclui uma operação específica.
router.delete('/api/endpoint', async (req, res) => {
    try {
        const routePath = String(req.query.path || '');
        const method = String(req.query.method || '').toLowerCase();
        const document = await readDocument();
        if (!document.paths?.[routePath]?.[method]) {
            return res.status(404).json({ success: false, message: 'Endpoint não encontrado.' });
        }
        if (!canEditGroup(req.user, operationGroup(document.paths[routePath][method]))) {
            return res.status(403).json({ success: false, message: 'Sua conta não pode excluir esta rota.' });
        }
        delete document.paths[routePath][method];
        if (!Object.keys(document.paths[routePath]).length) delete document.paths[routePath];
        await writeDocument(document);
        res.json({ success: true, message: `${method.toUpperCase()} ${routePath} excluída.` });
    } catch (error) {
        sendDocumentError(res, error, 'Não foi possível excluir a rota.');
    }
});

export default router;
