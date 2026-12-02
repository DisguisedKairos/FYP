'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { classify, redact, createReport, extractReportSections, evidence, runAgent } = require('../deploy/failure-triage');

const fakeApiKey = `sk-proj-${randomBytes(12).toString('hex')}`;

test('classifies PostgreSQL failures and suggests database checks', () => {
  const classifications = classify('ECONNREFUSED 127.0.0.1:5432 PostgreSQL database check failed');
  assert.ok(classifications.some(item => item.id === 'postgres'));
});

test('classifies Compose failures before generic unknown failures', () => {
  const classifications = classify('docker compose up failed because the container exited');
  assert.ok(classifications.some(item => item.id === 'compose'));
});

test('redacts database URLs and credential assignments', () => {
  const text = redact('postgresql://owner:secret@db/greenlink SERVICE_TOKEN=abcdef github_pat_123456');
  assert.doesNotMatch(text, /secret/);
  assert.doesNotMatch(text, /github_pat_/);
  assert.match(text, /SERVICE_TOKEN=\[redacted\]/);
});

test('creates an actionable report without raw secrets', () => {
  const report = createReport({ log: 'npm test failed: AssertionError\npostgresql://owner:secret@db/greenlink' });
  assert.match(report, /### Likely cause areas/);
  assert.match(report, /npm test/);
  assert.match(report, /### Suggested fix/);
  assert.match(report, /Update the implementation or test expectation/);
  assert.doesNotMatch(report, /secret@db/);
  assert.doesNotMatch(report, /Workflow:|Relevant evidence|Triage is advisory/);
  assert.deepEqual([...report.matchAll(/^### /gm)].map(match => match[0]), ['### ', '### ', '### ']);
});

test('keeps only the three requested sections from an agent report', () => {
  const report = extractReportSections([
    '# Agent report',
    'Extra introduction',
    '### Likely cause areas',
    '- Compose configuration',
    '### Evidence',
    '- internal detail',
    '### Suggested fix',
    '- Correct the service network.',
    '### Suggested checks',
    '1. docker compose config --quiet'
  ].join('\n'));

  assert.equal(report, [
    '### Likely cause areas',
    '- Compose configuration',
    '',
    '### Suggested fix',
    '- Correct the service network.',
    '',
    '### Suggested checks',
    '1. docker compose config --quiet'
  ].join('\n'));
});

test('evidence selects unique failure lines', () => {
  const lines = evidence('Build failed\nBuild failed\nTests passed\nAssertionError on result');
  assert.deepEqual(lines, ['Build failed', 'AssertionError on result']);
});

test('agent returns its final report when the model is configured', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { role: 'assistant', content: '## Agent report\n\nLikely source failure.' } }] }) });
  try {
    const report = await runAgent('npm run check failed', { conclusion: 'failure' }, {
      AGENTIC_TRIAGE_ENDPOINT: 'https://models.github.ai/inference/chat/completions', AGENTIC_TRIAGE_TOKEN: 'test-token', AGENTIC_TRIAGE_MODEL: 'test-model'
    });
    assert.match(report, /Agent report/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('agent is disabled when model configuration is absent', async () => {
  assert.equal(await runAgent('failed', { conclusion: 'failure' }, {}), null);
});

test('redacts common secrets, private data and credential-bearing URLs', () => {
  const text = redact([
    `OPENAI_API_KEY="${fakeApiKey}"`,
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature',
    'SERVICE_TOKEN=abcdef github_pat_123456',
    'contact user@example.com',
    'postgres://operator:password@db.example.test/greenlink'
  ].join('\n'));
  assert.doesNotMatch(text, /sk-proj-|eyJhbGci|abcdef|github_pat_|user@example.com|operator:password/);
  assert.match(text, /SERVICE_TOKEN=\[redacted\]/);
  assert.match(text, /email redacted/);
});

test('agent redacts logs sent to the model and secrets returned in its report', async () => {
  const originalFetch = global.fetch;
  let requestBody;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: 'assistant', content: '## Agent report\n\nLeaked password=hunter2.' } }] }) };
  };
  try {
    const report = await runAgent(`npm run check failed\nOPENAI_API_KEY=${fakeApiKey}`, { conclusion: 'failure' }, {
      AGENTIC_TRIAGE_ENDPOINT: 'https://models.github.ai/inference/chat/completions',
      AGENTIC_TRIAGE_TOKEN: 'test-token',
      AGENTIC_TRIAGE_MODEL: 'test-model'
    });
    assert.doesNotMatch(requestBody.messages[1].content, /sk-proj-/);
    assert.doesNotMatch(report, /hunter2/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('agent refuses untrusted endpoints before sending its token', async () => {
  const originalFetch = global.fetch;
  global.fetch = () => { throw new Error('fetch must not be called'); };
  try {
    await assert.rejects(runAgent('failed', { conclusion: 'failure' }, {
      AGENTIC_TRIAGE_ENDPOINT: 'https://attacker.example.test/collect',
      AGENTIC_TRIAGE_TOKEN: 'test-token',
      AGENTIC_TRIAGE_MODEL: 'test-model'
    }), /approved HTTPS endpoint/);
  } finally {
    global.fetch = originalFetch;
  }
});
