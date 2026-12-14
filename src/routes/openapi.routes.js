
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { fileURLToPath } from 'node:url';

const router = express.Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const openApiPath = process.env.BUILDER_OPENAPI_FILE
    ? path.resolve(process.env.BUILDER_OPENAPI_FILE)
    : path.resolve(__dirname, '../../docs/openapi.yaml');

const operationMethods = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']);

function filteredDocument(document, user) {
    if (user.isAdmin) return document;

    const allowedGroups = new Set(user.groups);
    for (const [routePath, pathItem] of Object.entries(document.paths || {})) {
        for (const [method, operation] of Object.entries(pathItem || {})) {
            if (!operationMethods.has(method.toLowerCase())) continue;
            const group = Array.isArray(operation?.tags) && operation.tags.length ? operation.tags[0] : 'Geral';
            if (!allowedGroups.has(group)) delete pathItem[method];
        }
        if (!Object.keys(pathItem || {}).some((key) => operationMethods.has(key.toLowerCase()))) {
            delete document.paths[routePath];
        }
    }

    document.tags = (document.tags || []).filter((tag) => allowedGroups.has(tag.name));

    const pending = [];
    const referenced = new Map();
    const collect = (value) => {
        if (Array.isArray(value)) {
            value.forEach(collect);
            return;
        }
        if (!value || typeof value !== 'object') return;
        for (const [key, nested] of Object.entries(value)) {
            if (key === 'security' && Array.isArray(nested)) {
                nested.forEach((requirement) => Object.keys(requirement || {}).forEach((name) => {
                    pending.push(['securitySchemes', name]);
                }));
            }
            if (key === '$ref' && typeof nested === 'string') {
                const match = nested.match(/^#\/components\/([^/]+)\/([^/]+)/);
                if (match) pending.push([
                    match[1].replace(/~1/g, '/').replace(/~0/g, '~'),
                    match[2].replace(/~1/g, '/').replace(/~0/g, '~')
                ]);
            } else {
                collect(nested);
            }
        }
    };

    collect(document.paths);
    collect(document.security);
    while (pending.length) {
        const [section, name] = pending.pop();
        if (referenced.get(section)?.has(name)) continue;
        const component = document.components?.[section]?.[name];
        if (!component) continue;
        if (!referenced.has(section)) referenced.set(section, new Set());
        referenced.get(section).add(name);
        collect(component);
    }

    const components = {};
    for (const [section, names] of referenced) {
        components[section] = Object.fromEntries([...names].map((name) => [name, document.components[section][name]]));
    }
    if (Object.keys(components).length) document.components = components;
    else delete document.components;
    return document;
}

// GET: disponibilizar especificação YAML
router.get('/openapi.yaml', (req, res) => {
    try {
        const document = YAML.parse(fs.readFileSync(openApiPath, 'utf8'));
        res.type('text/yaml').send(YAML.stringify(filteredDocument(document, req.user), { lineWidth: 0 }));

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Erro ao carregar OpenAPI.'
        });
    }
});

// GET: carregar conteúdo para o editor
router.get('/api/openapi', (req, res) => {
    try {
        const document = YAML.parse(fs.readFileSync(openApiPath, 'utf8'));
        res.type('text/plain').send(YAML.stringify(filteredDocument(document, req.user), { lineWidth: 0 }));

    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Erro ao carregar documentação.'
        });
    }
});

// PUT: salvar alterações
router.put('/api/openapi', (req, res) => {
    try {
        const { content } = req.body;

        if (typeof content !== 'string' || !content.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Conteúdo YAML não informado.'
            });
        }

        const document = YAML.parse(content);

        if (
            !document ||
            typeof document !== 'object' ||
            !document.openapi ||
            !document.info
        ) {
            return res.status(400).json({
                success: false,
                message: 'Especificação OpenAPI inválida.'
            });
        }

        // Salvar especificação
        fs.writeFileSync(openApiPath, content, 'utf8');

        return res.json({
            success: true,
            message: 'Documentação salva com sucesso.'
        });

    } catch (error) {
        return res.status(400).json({
            success: false,
            message: 'Erro ao validar YAML.',
            error: error.message
        });
    }
});

export default router;
