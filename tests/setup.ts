process.env['NODE_ENV'] = 'test';
process.env['LOG_LEVEL'] = 'silent';
process.env['JWT_ACCESS_SECRET'] ??= 'test-access-secret-that-is-long-enough-32';
process.env['JWT_REFRESH_SECRET'] ??= 'test-refresh-secret-that-is-different-32';
process.env['DATABASE_URL'] ??=
  'postgresql://nirjara:nirjara_dev_password@localhost:5432/nirjara_test?schema=public';
