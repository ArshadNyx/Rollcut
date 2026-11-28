import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as core from '@actions/core';
import { context } from '@actions/github';
import { runPipeline } from './pipeline.js';
import { attachToRelease, contentTypeFor } from './publish/release.js';
import { updateReadme } from './publish/readme.js';
function boolInput(name, fallback) {
    const raw = core.getInput(name).trim().toLowerCase();
    if (!raw)
        return fallback;
    return raw === 'true' || raw === 'yes' || raw === '1';
}
async function main() {
    const spec = core.getInput('spec', { required: true });
    const url = core.getInput('url') || undefined;
    const voice = core.getInput('voice') || undefined;
    const storageState = core.getInput('storage-state') || undefined;
    const tts = core.getInput('tts') || undefined;
    const outDir = core.getInput('out') || 'out';
    const attach = boolInput('attach-to-release', true);
    const shouldUpdateReadme = boolInput('update-readme', false);
    const token = core.getInput('token');
    const result = await runPipeline({
        specPath: spec,
        outDir,
        url,
        voice,
        tts,
        narration: boolInput('narration', true),
        subtitles: boolInput('subtitles', true),
        storageState,
        log: (m) => core.info(m),
    });
    // The Action always makes the GIF: it never passes `gif: false`.
    const gif = result.gif;
    core.setOutput('mp4', result.mp4);
    core.setOutput('gif', gif);
    core.setOutput('duration-seconds', result.durationSeconds.toFixed(2));
    const [mp4Stat, gifStat] = await Promise.all([stat(result.mp4), stat(gif)]);
    await core.summary
        .addHeading('Rollcut demo')
        .addTable([
        [
            { data: 'Asset', header: true },
            { data: 'Size', header: true },
            { data: 'Detail', header: true },
        ],
        [
            'demo.mp4',
            `${(mp4Stat.size / 1_000_000).toFixed(1)} MB`,
            `${result.durationSeconds.toFixed(1)}s, ${result.narrated ? `${result.lines} narrated lines` : 'silent'}`,
        ],
        ['demo.gif', `${(gifStat.size / 1_000_000).toFixed(1)} MB`, 'silent'],
    ])
        .write();
    let uploaded = [];
    if (result.gifOversize) {
        core.warning(`demo.gif is ${(gifStat.size / 1_000_000).toFixed(1)} MB, over the 8 MB that renders reliably in a README. Shorten the demo or drop the frame rate.`);
    }
    if (attach) {
        if (!token) {
            throw new Error('attach-to-release is on but no `token` was provided. Pass `token: ${{ github.token }}`.');
        }
        const assets = [result.mp4, gif, result.srt]
            .filter((p) => Boolean(p))
            .map((path) => ({ path: resolve(path), contentType: contentTypeFor(path) }));
        const urls = await attachToRelease({
            token,
            assets,
            onUpload: (name, downloadUrl) => core.info(`uploaded ${name} → ${downloadUrl}`),
        });
        core.setOutput('asset-urls', urls.join('\n'));
        uploaded = urls;
    }
    if (shouldUpdateReadme) {
        const gifUrl = uploaded.find((u) => u.endsWith('.gif'));
        const mp4Url = uploaded.find((u) => u.endsWith('.mp4'));
        if (!gifUrl || !mp4Url) {
            // A README embed needs hosted URLs, which only exist once the assets are
            // attached. Warn rather than fail: the video itself was produced fine.
            core.warning('update-readme needs attach-to-release to be on, so the embed has URLs to point at. Skipped.');
        }
        else {
            // Release-asset URLs are not readable by GitHub's image proxy on a
            // private repo, so the embed renders broken. Warn, but still commit:
            // the repo may be made public later.
            if (context.payload.repository?.private) {
                core.warning('update-readme embeds release assets, which do not render on a private repository. ' +
                    'The block will be committed but the GIF will show as broken until the repo is public.');
            }
            const tag = context.ref.startsWith('refs/tags/')
                ? context.ref.slice('refs/tags/'.length)
                : (context.payload.release?.tag_name ?? 'latest');
            await updateReadme({
                token,
                block: { gifUrl, mp4Url, tag, durationSeconds: result.durationSeconds },
                onResult: (m) => core.info(m),
            });
        }
    }
}
main().catch((err) => {
    core.setFailed(err.message);
});
//# sourceMappingURL=action.js.map