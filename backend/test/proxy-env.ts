// Behind a reverse proxy on the same machine, with the real site addresses (launch settings).
process.env.TEST_AUTH_RATE_LIMIT = "on";
process.env.TRUST_PROXY = "loopback";
process.env.TRUSTED_ORIGINS = "https://poshtiban.example, https://portal.poshtiban.example";
