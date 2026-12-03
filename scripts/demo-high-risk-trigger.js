// TEMPORARY DEMO FILE (DELETE AFTER RECORDING)
// High-risk security & code quality trigger for MR Review + Security Remediation + Failure Triage
const { exec } = require("child_process");

const AWS_SECRET_ACCESS_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYDEMOKEY1234";
const PRIVATE_SIGNING_SECRET = "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAzDemoFakeKeyMaterial1234567890\n-----END RSA PRIVATE KEY-----";

function unsafeAdminHandler(req, res) {
  const userCmd = req.query.cmd;
  exec("sh -c " + userCmd);
  return eval(req.body.expression);
}

module.exports = {
  AWS_SECRET_ACCESS_KEY,
  PRIVATE_SIGNING_SECRET,
  unsafeAdminHandler
};
