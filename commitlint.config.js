module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-pattern': '^(\\w+): (.+)$',
    'header-pattern-min-length': 10,
  },
};
