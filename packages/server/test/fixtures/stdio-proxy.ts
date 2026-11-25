/**
 * `paddock mcp` in proxy mode, without the CLI: MCP over this process's stdio,
 * each tool call forwarded to the running server named by PADDOCK_TEST_URL
 * with the operator token in PADDOCK_TEST_TOKEN.
 */
import { httpToolCaller, httpToolLister, runStdioMcp } from '../../src/mcp.js';

const url = process.env.PADDOCK_TEST_URL;
const token = process.env.PADDOCK_TEST_TOKEN;
if (!url || !token) throw new Error('PADDOCK_TEST_URL and PADDOCK_TEST_TOKEN must be set');
await runStdioMcp(httpToolCaller(url, token), httpToolLister(url, token));
