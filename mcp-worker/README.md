# GB Driver MCP — authentication-only stage

This is a separately deployed Worker with a service binding to the GB Driver
Worker. It has no D1 binding. The only MCP tool is `connection_status`.
Shift, trip, history and import APIs are deliberately out of scope.

The web feature is off by default. Keep it off on production until the privacy
notice is reviewed and the actual MCP client has been tested. No deployment on
this branch is required for local tests.

For staging: use a separate empty D1 and isolated web/MCP Workers. Apply
`worker/migrations/ai/0001_ai_schema.sql` and `0002_api_keys.sql` there, point
`AI_DB` at it, configure the staging web origin in a Google Web OAuth client
and set the public client ID as `GOOGLE_SIGN_IN_CLIENT_ID`. Set
`AI_AUTH_ENABLED=true` only on that staging web Worker. Configure the MCP
Worker service binding to the same staging web Worker. Its remote endpoint is
`/mcp`; the client must support a per-connection Authorization header.
The status test must return authenticated for the correct key and 401 after
revocation. Verify Google sign-in, opt-in, and the client's secret entry form
end-to-end. Do not copy keys into a conversation, URLs, or logs.

The test suite uses a fake Google verifier and local SQLite. It does not prove
Google OAuth origin enrollment, ChatGPT custom MCP bearer input, or Dot voice
integration. Current keys grant no permissions to use driving data. Review
backup and privacy scope separately before adding those APIs.
