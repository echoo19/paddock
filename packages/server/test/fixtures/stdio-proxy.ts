/** `gt3 mcp` in proxy mode without the CLI: forwards to GT3_TEST_URL with GT3_TEST_TOKEN. */
import { httpToolCaller, httpToolLister, runStdioMcp } from '../../src/mcp.js';

const url = process.env.GT3_TEST_URL;
const token = process.env.GT3_TEST_TOKEN;
if (!url || !token) throw new Error('GT3_TEST_URL and GT3_TEST_TOKEN must be set');
await runStdioMcp(httpToolCaller(url, token), httpToolLister(url, token));
