#!/usr/bin/env node
"use strict";

// The program `writeFakeCommand` links under the name of the command it
// fakes. What it does is in the files beside that link.

const fs = require("node:fs");

const link = process.argv[1];
const args = process.argv.slice(2);
const record = `${link}.calls`;
const seen = fs.existsSync(record)
  ? fs.readFileSync(record, "utf8").trim().split("\n").length
  : 0;
fs.appendFileSync(record, `${JSON.stringify(args)}\n`);
const answers = JSON.parse(fs.readFileSync(`${link}.answers.json`, "utf8"));
const answer = answers[Math.min(seen, answers.length - 1)];
require(`${link}.respond.cjs`)(args, answer);
process.exitCode ??= answer.exit;
