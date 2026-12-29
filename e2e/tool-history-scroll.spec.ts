import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 1366, height: 820 } })

for (const mode of ['grouped', 'detailed']) {
    test(`tool history: rapid desktop reversals in ${mode} mode`, async ({ page }) => {
        test.setTimeout(90_000)
        await page.addInitScript(value => localStorage.setItem('hapi-tool-card-display-mode', value), mode)
        await page.goto('/e2e-fixtures/history-load-fixture.html?toolHistory=1')
        const viewport = page.locator('.chat-scroll-y')
        await expect(viewport.locator('.happy-thread-messages > [id]').first()).toBeVisible()
        for (const count of [400, 600, 800]) {
            await page.evaluate(() => window.__probe.loadMore())
            await expect.poll(() => page.evaluate(() => window.__probe.windowState().messageCount)).toBe(count)
        }
        if (mode === 'grouped') {
            await expect(viewport.locator('[data-testid="tool-group-card-header"] [aria-expanded=false]').first()).toBeAttached()
        } else {
            await expect(viewport.locator('[data-hapi-code-body]').first()).toBeAttached()
        }
        await page.mouse.move(735, 401)
        await page.mouse.wheel(0, -Math.floor(await viewport.evaluate(el => el.scrollHeight * 0.49)))
        const distance = () => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
        await expect.poll(distance).toBeGreaterThan(5000)
        const start = await distance()
        const frames = await page.evaluateHandle(() => {
            const gaps: number[] = []
            let last = performance.now()
            let frame = requestAnimationFrame(function tick(now) {
                gaps.push(now - last)
                last = now
                frame = requestAnimationFrame(tick)
            })
            return () => {
                cancelAnimationFrame(frame)
                return gaps.sort((a, b) => a - b)
            }
        })
        for (let i = 0; i < 36; i++) {
            await page.mouse.wheel(0, (i % 12 < 6 ? -1 : 1) * 740)
            if (i === 5) await expect.poll(distance).toBeGreaterThan(start + 3000)
        }
        await expect.poll(distance).toBeLessThan(start + 1000)
        await expect.poll(() => page.evaluate(() => window.__probe.windowState().messageCount)).toBe(800)
        const gaps = await frames.evaluate(finish => finish())
        await frames.dispose()
        // Report timings, not a machine-specific frame budget, in CI.
        console.log({ mode, p95FrameMs: gaps[Math.floor(gaps.length * 0.95)], worstFrameMs: gaps.at(-1) })
    })
}
