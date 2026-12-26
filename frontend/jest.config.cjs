module.exports = {
  testEnvironment: 'jsdom',
  testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
  setupFilesAfterEnv: ['<rootDir>/src/setupTests.ts'],
  transform: {
    '^.+\\.(m?js|[jt]sx?)$': ['@swc/jest', { jsc: { parser: { syntax: 'typescript', tsx: true }, transform: { react: { runtime: 'automatic' } } } }],
  },
  moduleNameMapper: { '\\.module\\.css$': '<rootDir>/test/cssModuleMock.cjs', '\\.(css)$': '<rootDir>/test/styleMock.cjs', '\\.(png|jpe?g|svg|webp|webm|mp4|mp3)$': '<rootDir>/test/fileMock.cjs' },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'mjs', 'json'],
}
