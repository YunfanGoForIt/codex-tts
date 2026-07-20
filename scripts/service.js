#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { manageService } from '../src/service-manager.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [action = 'start'] = process.argv.slice(2);

manageService(action, { projectRoot }).catch((error) => {
  console.error(`${error.name || 'Error'}: ${error.message}`);
  process.exitCode = 1;
});
