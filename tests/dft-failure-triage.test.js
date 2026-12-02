'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { classify, redact, createReport, extractReportSections, evidence, runAgent } = require('../deploy/failure-triage');

const fakeApiKey = `sk-proj-${randomBytes(12).toString('hex')}`;

test('recognizes PostgreSQL errors', () => {
  const classifications = classify('ECONNREFUSED 127.0.0.1:5432 PostgreSQL database check failed');
  assert.ok(classifications.some(item => item.id === 'postgres'));
});

test('recognizes Docker Compose errors', () => {
  const classifications = classify('docker compose up failed because the container exited');
  assert.ok(classifications.some(item => item.id === 'compose'));
});

test('hides secrets in database URLs and settings', () => {
  const text = redact('postgresql://owner:secret@db/greenlink SERVICE_TOKEN=abcdef github_pat_123456');
  assert.doesNotMatch(text, /secret/);
  assert.doesNotMatch(text, /github_pat_/);
  assert.match(text, /SERVICE_TOKEN=\[redacted\]/);
});

test('creates a useful report without showing secrets', () => {
  const report = createReport({ log: 'npm test failed: AssertionError\npostgresql://owner:secret@db/greenlink' });
  assert.match(report, /### Likely cause areas/);
  assert.match(report, /npm test/);
  assert.match(report, /### Suggested fix/);
  assert.match(report, /Update the implementation or test expectation/);
  assert.doesNotMatch(report, /secret@db/);
  assert.doesNotMatch(report, /Workflow:|Relevant evidence|Triage is advisory/);
  assert.deepEqual([...report.matchAll(/^### /gm)].map(match => match[0]), ['### ', '### ', '### ']);
});

test('uses the failed step and log to find the problem', () => {
  const report = createReport({
    run: {
      conclusion: 'failure',
      jobs: [{
        name: 'Banking, security, browser and fraud tests',
        conclusion: 'failure',
        steps: [
          { name: 'Run npm run test:browser', conclusion: 'failure' }
        ]
      }]
    },
    log: 'Run npm run test:browser\tError: browser timed out waiting for page'
  });

  assert.match(report, /Browser workflow failure/);
  assert.match(report, /Run npm run test:browser/);
  assert.match(report, /browser timed out waiting for page/);
  assert.doesNotMatch(report, /Unknown CI failure/);
});

test('explains cancelled runs without blaming the code', () => {
  const report = createReport({
    run: {
      id: '46302421534',
      conclusion: 'cancelled',
      jobs: [{
        name: 'Banking, security, browser and fraud tests',
        conclusion: 'cancelled',
        steps: [
          { name: 'Run npm run test:browser', conclusion: 'cancelled' }
        ]
      }]
    },
    log: ''
  });

  assert.match(report, /Browser workflow failure was cancelled/);
  assert.match(report, /Run npm run test:browser/);
  assert.match(report, /does not establish a code defect/);
  assert.match(report, /gh run view 46302421534 --json jobs/);
  assert.doesNotMatch(report, /Unknown CI failure/);
});

test('keeps only the three report sections', () => {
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

test('finds unique error lines', () => {
  const lines = evidence('Build failed\nBuild failed\nTests passed\nAssertionError on result');
  assert.deepEqual(lines, ['Build failed', 'AssertionError on result']);
});

test('uses AI when it is configured', async () => {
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

test('does not use AI when it is not configured', async () => {
  assert.equal(await runAgent('failed', { conclusion: 'failure' }, {}), null);
});

test('hides common secrets and personal information', () => {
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

test('hides secrets in logs sent to AI and in its reply', async () => {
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

test('does not send a token to an unapproved AI URL', async () => {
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
