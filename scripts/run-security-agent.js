'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { runAgent } = require('../banking/agents/security-remediation');
(async () => {
  const report = await runAgent();
  const output = path.resolve(process.env.SECURITY_REPORT_PATH || 'reports/security-remediation.json');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(`Security report: ${output}`);
  console.log(`Status: ${report.status}; findings: ${report.totalFindings}`);
  console.log('Scanners:', report.scanStatus);
  if (process.argv.includes('--block-secrets')) {
    const hasSecret = report.findings.some(finding => finding.type === 'secret_leak');
    if (hasSecret) {
      console.error('Potential exposed credential detected. Review the redacted report and revoke and rotate any confirmed credential.');
      process.exitCode = 1;
    }
    if (report.status === 'INCOMPLETE_SCAN' || report.verification.tests !== 'passed') {
      console.error('Security scanning or agent tests failed.');
      process.exitCode = 2;
    }
    if (process.exitCode === undefined && report.totalFindings > 0) {
      console.warn('Security findings require review. See the report artifact.');
    }
  } else if (report.status === 'INCOMPLETE_SCAN') {
    process.exitCode = 2;
  } else if (report.status === 'REQUIRES_REVIEW') {
    process.exitCode = 1;
  }
})().catch(err => { console.error('Security agent failed:', err.message); process.exitCode = 2; });
