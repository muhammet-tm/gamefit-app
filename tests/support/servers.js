// Where the e2e servers listen. One definition, read by playwright.config.js
// and by the specs, so the two cannot name different ports.
//
// E2E_PORT: `vite preview` of the production build (most specs).
// E2E_CSP_PORT: tests/support/vercel-headers-server.mjs, the same build served
// with every header in vercel.json, which `vite preview` does not send
// (tests/csp.spec.js). Defaults to E2E_PORT + 10, so two runs given different
// E2E_PORT values also get different header-server ports.
export const E2E_PORT = Number(process.env.E2E_PORT) || 4173;
export const CSP_PORT = Number(process.env.E2E_CSP_PORT) || E2E_PORT + 10;
export const BASE_URL = process.env.E2E_BASE_URL || `http://localhost:${E2E_PORT}`;
/** False when E2E_BASE_URL points at a deployed environment: no local server is started then. */
export const IS_LOCAL = BASE_URL.includes('localhost');
export const CSP_BASE_URL = `http://localhost:${CSP_PORT}`;
/**
 * The header server answers violation reports itself, at this path, in place
 * of the production csp-report function, so a test run never posts reports to
 * the hosted project.
 */
export const LOCAL_REPORT_PATH = '/__csp-report';
