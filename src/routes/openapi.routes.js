
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { fileURLToPath } from 'node:url';

const router = express.Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const openApiPath = path.resolve(
    __dirname,
    '../../docs/openapi.yaml'
);

// GET: disponibilizar especificação YAML
router.get('/openapi.yaml', (req, res) => {
    try {
        const content = fs.readFileSync(openApiPath, 'utf8');

        res.type('text/yaml').send(content);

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
        const content = fs.readFileSync(openApiPath, 'utf8');

        res.type('text/plain').send(content);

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
