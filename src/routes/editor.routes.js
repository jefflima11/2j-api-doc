
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const router = express.Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const require = createRequire(import.meta.url);

const editorPath = path.dirname(
    require.resolve('swagger-editor-dist/package.json')
);

const editorHtmlPath = path.resolve(
    __dirname,
    '../../public/editor.html'
);

// Arquivos CSS e JavaScript do Swagger Editor
router.use(
    '/assets',
    express.static(editorPath)
);

// Interface do editor
router.get('/', (req, res) => {
    res.sendFile(editorHtmlPath);
});

export default router;
