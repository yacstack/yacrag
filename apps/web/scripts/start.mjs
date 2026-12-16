// Production entry: the built Nitro server on port 3010 unless PORT says otherwise.
process.env.PORT ||= process.env.WEB_PORT || '3010';
await import('../.output/server/index.mjs');
