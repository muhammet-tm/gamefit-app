// Receives content security policy violation reports from browsers.
//
// The policy in vercel.json names this function twice: `report-uri` (older
// browsers, application/csp-report) and `report-to csp-endpoint` with the
// Reporting-Endpoints header (application/reports+json). Browsers send reports
// without any credentials, so this function is deployed with verify_jwt =
// false (supabase/config.toml) and treats every request as untrusted. What it
// accepts, how much it reads, and what it logs are in
// ../_shared/csp-report.ts; it stores nothing and answers 204 with no body.
//
// Reports are read in the Supabase dashboard: Edge Functions, csp-report, Logs.
// Each violation is one line, for example
// {"event":"csp-violation","directive":"img-src","blocked":"https://example.com","document":"/coach","source":"none","disposition":"enforce"}
import { corsHeadersFor } from '../_shared/helpers.ts';
import { handleCspReport } from '../_shared/csp-report.ts';

Deno.serve((req) => handleCspReport(req, { log: (line) => console.log(line), corsHeaders: corsHeadersFor }));
