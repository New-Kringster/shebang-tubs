// Folders on the tubs page: drag in, make, rename, drag out, keep open, the menu.
import { chromium, type Page } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const touch of [false, true]) {
    const mock = await startMock();
    const page: Page = await browser.newPage({ hasTouch: touch, viewport: { width: touch ? 390 : 1440, height: 900 }, reducedMotion: 'reduce' });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(6000);
    const session = await page.context().newCDPSession(page);
    /** Holds the tile, moves it so the grabbed point lands at `to`, and lets go once `sign` shows. */
    const drag = async (tile: string, to: { x: number; y: number }, sign?: string): Promise<void> => {
      // Wait until nothing moves: a tile measured on its way would be missed.
      await page.waitForFunction(async (css) => {
        const place = (): string => { const r = document.querySelector(css)?.getBoundingClientRect(); return r ? `${r.x} ${r.y} ${r.width}` : ''; };
        const was = place();
        await new Promise((done) => setTimeout(done, 120));
        return was !== '' && was === place();
      }, tile);
      const from = (await page.locator(tile).boundingBox())!;
      const a = { x: from.x + 75, y: from.y + 30 };
      const b = { x: to.x + 75, y: to.y + 30 };
      if (touch) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
        await page.waitForSelector('.floating-tub');
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [b] });
      } else {
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.waitForSelector('.floating-tub');
        await page.mouse.move(b.x, b.y, { steps: 4 });
      }
      if (sign) await page.waitForSelector(sign);
      if (touch) await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      else await page.mouse.up();
    };
    const at = async (tile: string): Promise<{ x: number; y: number }> => (await page.locator(tile).first().boundingBox())!;
    const names = (where: string): Promise<(string | undefined)[]> => page.locator(`${where} :is(.tile, .folder-tile)`).evaluateAll((all) => all.map((t) => (t as HTMLElement).dataset.tub ?? `[${(t as HTMLElement).dataset.folder}]`));
    const tub = (name: string): string => `.fleet .tile[data-tub="${name}"]`;

    await page.goto(`${mock.url}/#/tubs`);
    await page.waitForSelector('.folder-tile');
    // The project strip is not part of this, and on a phone it pushes the tiles below the fold.
    const strip = async (): Promise<void> => { await page.locator('.folder-tile, .folder-section').first().evaluate((el) => el.scrollIntoView({ block: 'start' })); await page.evaluate(() => scrollBy(0, -60)); };
    await strip();
    assert.deepEqual(await names('.fleet-rest'), ['[Media]', 'beadreader', 'chiambucket-archive', 'flashdeck', 'minecraft', 'notes']);
    assert.match(await page.locator('.folder-tile').innerText(), /Media\s+2 of 3 running/);

    // On a folder: in it goes.
    await drag(tub('beadreader'), await at('.folder-tile'), '.folder-tile.joining');
    await page.waitForSelector(tub('beadreader'), { state: 'detached' });
    assert.match(await page.locator('.folder-tile').innerText(), /2 of 4 running/);
    assert.equal(await page.locator('.finish-arranging').count(), 0);

    // On another tub: the two make a folder, open with its name ready to change.
    await strip();
    await drag(tub('flashdeck'), await at(tub('chiambucket-archive')), `${tub('chiambucket-archive')}.joining`);
    const name = page.locator('.folder-title input');
    await name.waitFor();
    assert.equal(await name.inputValue(), 'New folder');
    await name.fill('Play');
    await name.press('Enter');
    await page.waitForSelector('.folder-name:text("Play")');
    assert.deepEqual((await names('.folder-tiles')).sort(), ['chiambucket-archive', 'flashdeck']);

    // Outside the open folder: out it comes. One press outside closes, though a name was typed.
    const box = (await page.locator('dialog.folder-dialog').boundingBox())!;
    await drag('.folder-tiles .tile[data-tub="flashdeck"]', { x: box.x, y: box.y - 120 }, '.floating-tub[data-note]');
    await page.waitForSelector('.folder-tiles .tile[data-tub="flashdeck"]', { state: 'detached' });
    await page.mouse.click(5, 5);
    await page.waitForSelector('dialog', { state: 'detached' });
    await page.waitForSelector(tub('flashdeck'));
    assert.equal(await page.locator('.folder-tile').count(), 2);

    // Kept open: a section with its tubs, also after a reload, and a tile again.
    const menu = async (folder: string, item: string): Promise<void> => {
      await page.locator(`[data-folder="${folder}"] > :is(.folder-card-front, .section-head) > .menu > .btn`).click();
      await page.locator('.menu.open .menu-item', { hasText: item }).click();
    };
    await menu('Media', 'Keep open');
    await page.waitForSelector('.folder-section[data-folder="Media"]');
    await menu('Play', 'Keep open');
    await page.waitForSelector('.folder-section[data-folder="Play"]');
    const open = (): Promise<string[]> => page.locator('.folder-section h2').allInnerTexts();
    assert.deepEqual(await open(), ['Media', 'Play']);
    await menu('Play', 'Move up');
    await page.waitForFunction(() => document.querySelector('.folder-section h2')?.textContent === 'Play');
    await page.reload();
    await page.waitForSelector('.folder-section');
    assert.deepEqual(await open(), ['Play', 'Media']);
    assert.equal(await page.locator('.rest-head').innerText(), 'Everything else');
    if (!touch) {
      // From one section to another, and out to the rest.
      await strip();
      await drag('.folder-section .tile[data-tub="sonarr"]', await at('.folder-section .tile[data-tub="chiambucket-archive"]'), '.folder-section[data-folder="Play"].joining');
      await page.waitForSelector('.folder-section[data-folder="Play"] .tile[data-tub="sonarr"]');
      await drag('.folder-section .tile[data-tub="sonarr"]', await at('.fleet-rest .tile'), '.floating-tub[data-note]');
      await page.waitForSelector('.fleet-rest .tile[data-tub="sonarr"]');
    }
    await menu('Play', 'Show as tile');
    await page.waitForSelector('.folder-tile[data-folder="Play"]');

    // A color from the menu paints at once, with the menu still open, and stays through a rename and a reload.
    const front = (where: string): Promise<string> => page.locator(where).evaluate((el) => getComputedStyle(el).getPropertyValue('--front').trim());
    const play = '.folder-tile[data-folder="Play"]';
    assert.equal(await front(play), '#e9b949');
    await page.locator(`${play} .menu > .btn`).click();
    await page.locator('.menu.open .swatch[aria-label="Blue"]').click();
    await page.waitForFunction((x) => document.querySelector(x)?.classList.contains('folder-tint'), play);
    assert.equal(await front(play), '#4d9de0');
    await page.waitForTimeout(5600);
    assert.equal(await page.locator('.menu.open').count(), 1, 'new readings leave an open menu alone');
    await page.keyboard.press('Escape');
    await menu('Play', 'Rename');
    await page.locator('.folder-title input').fill('Games');
    await page.locator('.folder-title input').press('Enter');
    await page.waitForSelector('.folder-name:text("Games")');
    await page.mouse.click(5, 5);
    await page.waitForSelector('.folder-tile[data-folder="Games"]');
    await page.reload();
    await page.waitForSelector('.folder-tile[data-folder="Games"]');
    assert.equal(await front('.folder-tile[data-folder="Games"]'), '#4d9de0');

    // Two folders change places, and the tubs below keep theirs.
    const loose = await names('.fleet-rest .fleet');
    await menu('Media', 'Show as tile');
    await page.waitForFunction(() => document.querySelectorAll('.folder-tile').length === 2);
    const row = await names('.folder-cards');
    await page.locator('.folder-tile').first().locator('.folder-card-name').focus();
    await page.keyboard.press('Alt+ArrowRight');
    await page.waitForFunction((x) => (document.querySelector('.folder-tile') as HTMLElement).dataset.folder === x, row[1]!.slice(1, -1));
    await page.reload();
    await page.waitForSelector('.folder-tile');
    assert.deepEqual(await names('.folder-cards'), [...row].reverse());
    assert.deepEqual(await names('.fleet-rest .fleet'), loose);
    await menu('Media', 'Keep open');
    await page.waitForSelector('.folder-section[data-folder="Media"]');

    // Without dragging: the menu moves a tub into a folder and out of it.
    await page.locator(`${tub('notes')} .menu > .btn`).click();
    await page.locator('.menu.open .menu-item', { hasText: 'Move to folder' }).click();
    await page.waitForSelector('.folder-choice');
    assert.deepEqual(await page.locator('.folder-choice :is(.folder-card-name, strong)').allInnerTexts(), ['Games', 'Media', 'New folder']);
    await page.locator('.folder-choice .folder-card-name', { hasText: 'Media' }).click();
    await page.waitForSelector('.folder-section .tile[data-tub="notes"]');
    await page.locator(`${tub('notes')} .menu > .btn`).click();
    await page.locator('.menu.open .menu-item', { hasText: 'Move to folder' }).click();
    await page.locator('.folder-picker .btn', { hasText: 'Take out of folder' }).click();
    await page.waitForSelector('.fleet-rest .tile[data-tub="notes"]');

    // Removing the folder leaves its tubs.
    await menu('Games', 'Delete folder');
    await page.locator('.confirm-dialog .btn-danger').click();
    await page.waitForSelector('.folder-tile[data-folder="Games"]', { state: 'detached' });
    await page.waitForSelector('.fleet-rest .tile[data-tub="chiambucket-archive"]');

    // Stop all stops the ones running, no others.
    const asked: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && /\/(start|stop)$/.test(r.url())) asked.push(r.url().split('/').slice(-2).join('/')); });
    await menu('Media', 'Stop all');
    await page.waitForFunction(() => /Stopping/.test(document.querySelector('.folder-section')?.textContent ?? ''));
    await page.waitForTimeout(400);
    assert.deepEqual(asked, touch ? ['jellyfin/stop', 'sonarr/stop'] : ['jellyfin/stop']);
    assert.deepEqual(errors, []);
    console.log('PASS', touch ? 'touch' : 'mouse', 'folders: drag in, make, rename, drag out, keep open, colors, order, move by menu, remove, stop all');
    await page.close();
    await mock.close();
  }
} finally { await browser.close(); }
