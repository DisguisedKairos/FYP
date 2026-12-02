'use strict';

// Test the Security Remediation Agent

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runSecurityAgent, scanTool } =
    require('../banking/agents/security-remediation');

// Test 1: Detect secret leaks without exposing credentials
test('reports secret leaks without copying the secret', () => {

    const report = runSecurityAgent({
        gitleaks: [
            {
                RuleID: 'generic-api-key',
                File: 'config.js',
                StartLine: 4,
                Secret: 'very-secret',
                Match: 'very-secret'
            }
        ],

        scans: {
            npmAudit: 'passed',
            gitleaks: 'passed',
            semgrep: 'passed'
        }
    });

    assert.equal(report.status, 'REQUIRES_REVIEW');
    assert.equal(report.severitySummary.CRITICAL, 1);

    // The secret should not appear in the report
    assert.equal(
        JSON.stringify(report).includes('very-secret'),
        false
    );
});

// Test 2: Detect incomplete security scans
test('reports incomplete scans rather than claiming safe', () => {

    const report = runSecurityAgent();

    assert.equal(report.status, 'INCOMPLETE_SCAN');
});

// Test 3: Require verification after scanning
test('requires verification even with no findings', () => {

    const report = runSecurityAgent({
        scans: {
            npmAudit: 'passed',
            gitleaks: 'passed',
            semgrep: 'passed'
        }
    });

    assert.equal(report.status, 'PENDING_VERIFICATION');
});

// Test 4: Produce successful report after verification
test('produces no findings detected only when scans and verification passed', () => {

    const report = runSecurityAgent({
        scans: {
            npmAudit: 'passed',
            gitleaks: 'passed',
            semgrep: 'passed'
        },

        verification: {
            tests: 'passed',
            rescan: 'passed'
        }
    });

    assert.equal(report.status, 'NO_FINDINGS_DETECTED');
});

// Test 5: Read npm audit vulnerabilities
test('handles npm audit vulnerabilities', () => {

    const report = runSecurityAgent({
        npmAudit: {
            vulnerabilities: {
                example: {
                    severity: 'high'
                }
            }
        }
    });

    assert.equal(
        report.findings[0].type,
        'vulnerable_dependency'
    );

    assert.equal(report.severitySummary.HIGH, 1);
});

test('classifies Semgrep hard-coded credentials as secret findings', () => {
    const report = runSecurityAgent({
        semgrep: {
            results: [
                {
                    check_id: 'hardcoded-credential',
                    path: 'service.js',
                    start: { line: 10 },
                    extra: {
                        metadata: { cwe: ['CWE-798: Use of Hard-coded Credentials'] },
                        severity: 'WARNING',
                        lines: 'dummy-credential-value'
                    }
                },
                {
                    check_id: 'hardcoded-password',
                    path: 'settings.py',
                    extra: { metadata: { cwe: 'CWE-259' } }
                },
                {
                    check_id: 'unrelated-security-rule',
                    path: 'service.js',
                    extra: { metadata: { cwe: ['CWE-78'] } }
                }
            ]
        }
    });

    assert.deepEqual(report.findings.map(finding => finding.type), [
        'secret_leak', 'secret_leak', 'insecure_code'
    ]);
    assert.doesNotMatch(JSON.stringify(report), /dummy-credential-value/);
});

test('detects a fake credential in a tracked snapshot and excludes ignored local files', t => {
    const command = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks';
    const version = spawnSync(command, ['version']);
    if (version.error?.code === 'ENOENT') {
        t.skip('Gitleaks is required for the scanner integration test.');
        return;
    }
    assert.equal(version.status, 0);

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenlink-scan-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', [
        '-c', 'core.hooksPath=' + path.join(root, 'no-hooks'),
        '-c', 'user.name=Greenlink tests',
        '-c', 'user.email=tests@example.test',
        '-c', 'commit.gpgsign=false',
        ...args
    ], { cwd: root, stdio: 'pipe' });

    git('init', '--quiet', '--template=');
    fs.writeFileSync(path.join(root, '.gitignore'), '.env\n');
    git('add', '--', '.gitignore');
    git('commit', '--quiet', '-m', 'Add clean test fixture');

    // Format-only data generated within this isolated test.
    const fakeCredential = 'ghp_' + randomBytes(18).toString('hex');
    for (const file of ['.env', 'service.conf']) {
        fs.writeFileSync(path.join(root, file), `SERVICE_TOKEN=${fakeCredential}\n`);
    }
    git('add', '--', 'service.conf');

    const result = scanTool('gitleaks_scan', root);
    assert.equal(result.status, 'passed', result.error);
    assert.ok(result.findings.some(finding =>
        finding.type === 'secret_leak' && finding.location === 'service.conf:1'
    ));
    assert.ok(result.findings.every(finding => !finding.location.startsWith('.env:')));
    assert.ok(!JSON.stringify(result).includes(fakeCredential));
});

test('CI command fails on a secret finding or an incomplete scan', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'greenlink-gate-test-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const output = path.join(directory, 'report.json');
    const root = path.resolve(__dirname, '..');
    const scans = { npmAudit: 'passed', gitleaks: 'passed', semgrep: 'passed' };
    const verification = { tests: 'passed' };
    const driver = [
        "const agent = require('./banking/agents/security-remediation');",
        'agent.runAgent = async () => agent.runSecurityAgent(JSON.parse(process.argv[1]));',
        "process.argv.push('--block-secrets');",
        "require('./scripts/run-security-agent');"
    ].join('\n');

    for (const [name, input, expected] of [
        ['clean scan', { scans }, 0],
        ['advisory', { scans, findings: [{ type: 'insecure_code' }] }, 0],
        ['credential finding', { scans, findings: [{ type: 'secret_leak' }] }, 1],
        ['incomplete Gitleaks scan', { scans: { ...scans, gitleaks: 'failed' } }, 2]
    ]) {
        const result = spawnSync(process.execPath, [
            '-e', driver, JSON.stringify({ verification, ...input })
        ], {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, SECURITY_REPORT_PATH: output }
        });
        assert.equal(result.status, expected, `${name}: ${result.stderr}`);
        assert.doesNotThrow(() => JSON.parse(fs.readFileSync(output, 'utf8')), name);
        fs.unlinkSync(output);
    }
});
