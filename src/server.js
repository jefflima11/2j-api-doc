
import app from './app.js';

const PORT = process.env.PORT || 4021;

app.listen(PORT, () => {
    console.log('\n2J Systems | API Documentation');
    console.log('-----------------------------------');
    console.log(`Home:           http://localhost:${PORT}`);
    console.log('-----------------------------------\n');
});
