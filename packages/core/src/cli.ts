#!/usr/bin/env node
import { cliMain } from './cli-lib.js';

const { code, stream, text } = cliMain(process.argv.slice(2));
process[stream].write(`${text}\n`);
process.exitCode = code;
