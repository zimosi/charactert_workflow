require('dotenv').config();
const express = require('express');
const cors = require('cors');

// Triggers the OPENAI_API_KEY presence check before the server starts.
require('./lib/openaiClient');

const generateRouter = require('./routes/generate');
const characterRouter = require('./routes/character');

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static('public'));
app.use('/outputs', express.static('outputs'));

app.use('/api', generateRouter);
app.use('/api', characterRouter);

app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
