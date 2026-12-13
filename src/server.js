
import app from './app.js';

const PORT = process.env.PORT || 4021;

app.listen(PORT, () => {
    console.log('\n2J Systems | API Documentation');
    console.log('-----------------------------------');
    console.log(`Home:           http://localhost:${PORT}`);
    console.log(`Swagger UI:     http://localhost:${PORT}/swagger`);
    console.log(`Scalar:         http://localhost:${PORT}/scalar`);
    console.log(`Swagger Editor: http://localhost:${PORT}/editor`);
    console.log('-----------------------------------\n');
});
