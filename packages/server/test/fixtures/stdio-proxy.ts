/**
 * `gt3 mcp` in proxy mode, without the CLI: MCP over this process's stdio,
 * each tool call forwarded to the running server named by GT3_TEST_URL
 * with the operator token in GT3_TEST_TOKEN.
 */
import { httpToolCaller, httpToolLister, runStdioMcp } from '../../src/mcp.js';

const url = process.env.GT3_TEST_URL;
const token = process.env.GT3_TEST_TOKEN;
if (!url || !token) throw new Error('GT3_TEST_URL and GT3_TEST_TOKEN must be set');
await runStdioMcp(httpToolCaller(url, token), httpToolLister(url, token));
