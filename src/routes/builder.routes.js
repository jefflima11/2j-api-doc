import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const router = express.Router();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const openApiPath = path.resolve(__dirname, '../../docs/openapi.yaml');
const serverSessionId = randomUUID();

function readDocument() {
    const document = YAML.parse(fs.readFileSync(openApiPath, 'utf8'));
    if (!document || typeof document !== 'object' || !document.openapi || !document.info) {
        throw new Error('O arquivo openapi.yaml não contém uma especificação OpenAPI válida.');
    }
    document.paths ??= {};
    document.tags ??= [];
    return document;
}

function writeDocument(document) {
    fs.writeFileSync(openApiPath, YAML.stringify(document, { lineWidth: 0 }), 'utf8');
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

    if (!['get', 'post', 'put', 'patch', 'delete', 'options', 'head'].includes(method)) {
        throw new Error('Método HTTP inválido.');
    }
    if (!routePath.startsWith('/')) throw new Error('A rota deve começar com /.');
    if (!summary) throw new Error('Informe o resumo da operação.');

    const parameters = Array.isArray(body.parameters) ? body.parameters : [];
    const responsesInput = Array.isArray(body.responses) ? body.responses : [];

    // Começa com a operação existente para preservar campos não editados pelo formulário.
    const operation = { ...existing };
    operation.tags = [tag];
    operation.summary = summary;
    operation.description = String(body.description || '').trim() || undefined;
    operation['x-builder-remember-values'] = Boolean(body.rememberValues);
    applyAuthConfig(document, operation, body.auth, method, routePath);
    operation.parameters = parameters.filter(p => String(p.name || '').trim()).map(p => ({
        name: String(p.name).trim(),
        in: p.in || 'query',
        required: Boolean(p.required),
        ...(p.description ? { description: String(p.description).trim() } : {}),
        schema: { type: p.type || 'string' }
    }));

    if (body.requestBody?.enabled) {
        const properties = {};
        const required = [];
        for (const p of (body.requestBody.properties || [])) {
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
    return { method, routePath, tag, operation };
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

// Lista todas as operações definidas no OpenAPI.
router.get('/api/endpoints', (req, res) => {
    try {
        const document = readDocument();
        const endpoints = [];
        for (const [routePath, pathItem] of Object.entries(document.paths)) {
            for (const [method, operation] of Object.entries(pathItem || {})) {
                if (!['get','post','put','patch','delete','options','head'].includes(method.toLowerCase())) continue;
                endpoints.push({
                    path: routePath,
                    method: method.toUpperCase(),
                    summary: operation?.summary || '',
                    tag: operation?.tags?.[0] || 'Geral'
                });
            }
        }
        endpoints.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
        res.json(endpoints);
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

router.get('/api/environments', (req, res) => {
    try {
        const document = readDocument();
        res.json(document.servers || []);
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

router.put('/api/environments', (req, res) => {
    try {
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

        const document = readDocument();
        document.servers = normalizedServers;
        writeDocument(document);
        res.json({ success: true, servers: normalizedServers });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
});

router.get('/api/session', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ id: serverSessionId });
});

// Carrega uma operação específica para edição.
router.get('/api/endpoint', (req, res) => {
    try {
        const { path: routePath, method } = req.query;
        const document = readDocument();
        const operation = document.paths?.[routePath]?.[String(method || '').toLowerCase()];
        if (!operation) return res.status(404).json({ success: false, message: 'Endpoint não encontrado.' });
        res.json({
            path: routePath,
            method: String(method).toUpperCase(),
            operation,
            servers: document.servers || [],
            auth: authConfigForOperation(operation, document.components?.securitySchemes)
        });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
});

// Cria uma nova operação.
router.post('/api/endpoint', (req, res) => {
    try {
        const document = readDocument();
        const { method, routePath, tag, operation } = operationFromBody(req.body, {}, document);
        document.paths[routePath] ??= {};
        if (document.paths[routePath][method]) {
            return res.status(409).json({ success: false, message: `A operação ${method.toUpperCase()} ${routePath} já existe.` });
        }
        document.paths[routePath][method] = operation;
        if (!document.tags.some(t => t.name === tag)) document.tags.push({ name: tag });
        writeDocument(document);
        res.json({ success: true, message: `${method.toUpperCase()} ${routePath} criada.` });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
});

// Atualiza operação existente, preservando campos não representados no formulário.
router.put('/api/endpoint', (req, res) => {
    try {
        const document = readDocument();
        const oldPath = String(req.body.oldPath || '').trim();
        const oldMethod = String(req.body.oldMethod || '').toLowerCase();
        const existing = document.paths?.[oldPath]?.[oldMethod];
        if (!existing) return res.status(404).json({ success: false, message: 'Endpoint original não encontrado.' });

        const { method, routePath, tag, operation } = operationFromBody(req.body, existing, document);
        if ((oldPath !== routePath || oldMethod !== method) && document.paths?.[routePath]?.[method]) {
            return res.status(409).json({ success: false, message: `Já existe ${method.toUpperCase()} ${routePath}.` });
        }

        delete document.paths[oldPath][oldMethod];
        if (!Object.keys(document.paths[oldPath]).length) delete document.paths[oldPath];
        document.paths[routePath] ??= {};
        document.paths[routePath][method] = operation;
        if (!document.tags.some(t => t.name === tag)) document.tags.push({ name: tag });
        writeDocument(document);
        res.json({ success: true, message: `${method.toUpperCase()} ${routePath} atualizada.` });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
});

// Exclui uma operação específica.
router.delete('/api/endpoint', (req, res) => {
    try {
        const routePath = String(req.query.path || '');
        const method = String(req.query.method || '').toLowerCase();
        const document = readDocument();
        if (!document.paths?.[routePath]?.[method]) {
            return res.status(404).json({ success: false, message: 'Endpoint não encontrado.' });
        }
        delete document.paths[routePath][method];
        if (!Object.keys(document.paths[routePath]).length) delete document.paths[routePath];
        writeDocument(document);
        res.json({ success: true, message: `${method.toUpperCase()} ${routePath} excluída.` });
    } catch (error) {
        res.status(400).json({ success: false, message: error.message });
    }
});

export default router;
