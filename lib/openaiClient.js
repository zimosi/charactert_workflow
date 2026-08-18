require('dotenv').config();
const OpenAI = require('openai');

if (!process.env.OPENAI_API_KEY) {
  console.error('Missing OPENAI_API_KEY in environment (.env file).');
  process.exit(1);
}

module.exports = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
