import { bootstrapAdmin } from '../src/auth.js';

try {
    const username = process.env.BUILDER_ADMIN_USERNAME;
    if (!username) {
        throw new Error('Defina BUILDER_ADMIN_USERNAME no ambiente antes de executar.');
    }
    const admin = await bootstrapAdmin(username);
    console.log(`Administrador "${admin.username}" criado. A senha temporária é o próprio usuário e deverá ser alterada no primeiro acesso.`);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
