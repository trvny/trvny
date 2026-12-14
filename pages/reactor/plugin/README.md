# IBC plugins

Existing Hub MCP; no new server. Run `python3 package.py --output /tmp/ibc-plugins`.

- OpenAI: upload `ibc-openai.zip` as a private plugin. OAuth DCR.
- Claude: Customize > Plugins > Upload plugin, `ibc-claude.zip`. Remote connector; if needed add manually at https://bartek.lol/shitpost/mcp.
- OAuth: same editorial code, choose author. Optional separate administrator credential. Never include secrets in packages.
- Skills and icon copied from canonical Reactor source at package time. Claude host controls whether it displays MCP logo. No independent scheduler or paid API.
- Publishing remains subject to server gates, previews and limits.
