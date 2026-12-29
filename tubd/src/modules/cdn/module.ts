// CDN & Functions: the files, pages and functions the owner publishes, on a port and an address of their own.
import { defineModule, TubError } from 'tubd/module';
import { cdnActions } from './actions.ts';
import { Cdn } from './cdn.ts';
import { Functions, type RuntimeImage } from './functions.ts';

/** What the core does for the CDN's address (src/main.ts). */
export interface CdnAddress {
  /** Where links point: https://cdn.example.com, or '' while there is no domain. */
  origin(): string;
  /** Puts the address online. */
  publish(): Promise<void>;
  /** Takes it out of the routes and keeps the name, so the links work again later. */
  withdraw(): Promise<void>;
  /** Nothing is published: a tub may have the name. */
  release(): Promise<void>;
}
/** Where it serves files. `runtimeDir`: functions run in a container and this folder holds its socket. */
export interface CdnPlace { port: number; host: string; runtimeDir?: string }

export default defineModule<Cdn>({
  id: 'cdn',
  title: 'CDN & Functions',
  about: 'Public links for files, pages and small functions',
  actions: cdnActions,
  older: ['cdn.sqlite'],
  async start(ctx) {
    const address = ctx.use<CdnAddress>('cdn-address'), place = ctx.use<CdnPlace>('cdn-place');
    let on = true;
    const still = () => { if (!on) throw new TubError(409, 'CDN & Functions is off. Nothing was published.'); };
    // An upload that outlives the stop must not put the address back.
    const publish = async () => { still(); await address.publish(); still(); };
    const cdn = new Cdn(ctx.path('cdn.sqlite'), () => address.origin(), publish, place.runtimeDir, ctx.use<RuntimeImage>('functions-image'));
    ctx.onStop(() => cdn.close());
    cdn.sweep();
    ctx.every(60_000, () => cdn.sweep());
    // A listener of its own keeps uploaded HTML off the dashboard's origin.
    await ctx.listen(place, (req, res) => cdn.serve(req, res));
    ctx.onStop(() => { on = false; return address.withdraw(); });
    // In the background: files are served here whether or not Cloudflare answers.
    void (cdn.hasItems() ? address.publish() : address.release()).catch((err: Error) => ctx.log(`address unavailable: ${err.message}`));
    return cdn;
  },
  // Its functions' container goes on when Tubs is killed, or when an older Tubs ran it meanwhile.
  clear: (ctx) => new Functions(ctx.use<CdnPlace>('cdn-place').runtimeDir).end(),
  losing(cdn) {
    const { length } = cdn.list().items;
    return length ? `${length} ${length === 1 ? 'link' : 'links'}` : undefined;
  },
  without: 'will stop working, even in apps, but you’ll keep your files.',
});
