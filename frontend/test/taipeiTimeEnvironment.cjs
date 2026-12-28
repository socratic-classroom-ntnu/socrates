// 當地日期的測試固定在台北時間：CI 跑在 UTC，用 UTC 算日期的錯在那裡看不出來。
// 要在 jest 的環境裡設：測試檔裡的 process.env 是複本，改它不會換時區。
const { TestEnvironment } = require('jest-environment-jsdom')

module.exports = class extends TestEnvironment {
  async setup() {
    this.outerTimeZone = process.env.TZ
    process.env.TZ = 'Asia/Taipei'
    await super.setup()
  }

  async teardown() {
    await super.teardown()
    if (this.outerTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = this.outerTimeZone
  }
}
