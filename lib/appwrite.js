const { Client, Databases } = require('node-appwrite');
const path = require('path');
require('dotenv').config();

const endpoint = process.env.APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID;
const apiKey = process.env.APPWRITE_API_KEY;

if (!endpoint || !projectId || !apiKey) {
  console.warn('[Appwrite] Missing environment variables. Deployment may fail if not set in Render/Firebase dashboard.');
}

const client = new Client();
if (endpoint) client.setEndpoint(endpoint);
if (projectId) client.setProject(projectId);
if (apiKey) client.setKey(apiKey);

const db = new Databases(client);
const DB_ID = 'genace_db';

module.exports = { client, db, DB_ID };
