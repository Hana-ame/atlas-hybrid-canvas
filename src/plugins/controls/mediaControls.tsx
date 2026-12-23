import { Suspense, lazy } from 'react';
import { ImageNodeBlock } from '../../canvas/blocks/media/ImageNodeBlock';
import { forceBackendProxy } from '../../core/runtime/runtimeConfig';
import type { ContentLeafBlock } from '../../core/types';
import { LazyFallback, parseVarBoolean, resolveNodeActions, type BlockRenderer } from '../../canvas/blocks/blockContext';

const PdfViewerBlock = lazy(() =>
  import('../../canvas/blocks/media/PdfViewerBlock').then((m) => ({ default: m.PdfViewerBlock }))
);
const VideoNodeBlock = lazy(() =>
  import('../../canvas/blocks/media/VideoNodeBlock').then((m) => ({ default: m.VideoNodeBlock }))
);

export const MEDIA_BLOCK_RENDERERS: {
  [K in 'pdf' | 'image' | 'video']: BlockRenderer<Extract<ContentLeafBlock, { type: K }>>;
} = {
  pdf: (block, ctx) => {
    const { entity, idx, mediaActive } = ctx;
    const actions = resolveNodeActions(ctx);
    const urlKey = block.bindUrl || 'pdfUrl';
    const pageKey = block.bindPage || 'pdfPage';
    const proxyKey = block.bindProxy || 'pdfUseProxy';
    const curUrl =
      entity.effectiveVars?.[urlKey] !== undefined
        ? String(entity.effectiveVars[urlKey])
        : String(block.url ?? '');
    const curPage =
      entity.effectiveVars?.[pageKey] !== undefined
        ? Number(entity.effectiveVars[pageKey]) || 1
        : Number(block.page) || 1;
    const totalKey = 'pdfTotalPages';
    const curProxy =
      entity.effectiveVars?.[proxyKey] !== undefined
        ? parseVarBoolean(entity.effectiveVars[proxyKey])
        : Boolean(block.useProxy);
    const curTotal =
      entity.effectiveVars?.[totalKey] !== undefined
        ? Number(entity.effectiveVars[totalKey]) || 0
        : 0;
    return (
      <Suspense key={`pdf-${block.id}-${idx}`} fallback={LazyFallback}>
        <PdfViewerBlock
          url={curUrl}
          page={curPage}
          totalPages={curTotal > 0 ? curTotal : undefined}
          useProxy={curProxy}
          mediaActive={mediaActive}
          onChangeUrl={(nextUrl) => actions.setVarsLive(entity.id, { [urlKey]: nextUrl })}
          onChangePage={(nextPage) => actions.setVarsLive(entity.id, { [pageKey]: String(nextPage) })}
          onChangeTotalPages={(nextTotal) =>
            actions.setVarsLive(entity.id, { [totalKey]: nextTotal > 0 ? String(nextTotal) : '' })
          }
          onChangeUseProxy={(nextProxy) => actions.setVarsLive(entity.id, { [proxyKey]: nextProxy ? 'true' : '' })}
        />
      </Suspense>
    );
  },
  image: (block, ctx) => {
    const { entity, idx, mediaActive } = ctx;
    const actions = resolveNodeActions(ctx);
    const urlKey = block.bindUrl || 'imageUrl';
    const captionKey = block.bindCaption || 'imageCaption';
    const fitKey = block.bindFit || 'imageFit';
    const curUrl =
      entity.effectiveVars?.[urlKey] !== undefined
        ? String(entity.effectiveVars[urlKey])
        : String(block.url ?? '');
    const curCaption =
      entity.effectiveVars?.[captionKey] !== undefined
        ? String(entity.effectiveVars[captionKey])
        : String(block.caption ?? '');
    const rawFit =
      entity.effectiveVars?.[fitKey] !== undefined
        ? String(entity.effectiveVars[fitKey])
        : String(block.fit ?? 'contain');
    const curFit: 'contain' | 'cover' = rawFit === 'cover' ? 'cover' : 'contain';
    return (
      <ImageNodeBlock
        key={`img-${block.id}-${idx}`}
        url={curUrl}
        caption={curCaption}
        fit={curFit}
        mediaActive={mediaActive}
        onChangeUrl={(nextUrl) => actions.setVarsLive(entity.id, { [urlKey]: nextUrl })}
        onChangeFit={(nextFit) => actions.setVarsLive(entity.id, { [fitKey]: nextFit })}
      />
    );
  },

  video: (block, ctx) => {
    const { entity, idx, mediaActive } = ctx;
    const actions = resolveNodeActions(ctx);
    const urlKey = block.bindUrl || 'videoUrl';
    const loopKey = block.bindLoop || 'videoLoop';
    const mutedKey = block.bindMuted || 'videoMuted';
    const curUrl =
      entity.effectiveVars?.[urlKey] !== undefined
        ? String(entity.effectiveVars[urlKey])
        : String(block.url ?? '');
    const curLoop =
      entity.effectiveVars?.[loopKey] !== undefined
        ? parseVarBoolean(entity.effectiveVars[loopKey])
        : Boolean(block.loop);
    const curMuted =
      entity.effectiveVars?.[mutedKey] !== undefined
        ? parseVarBoolean(entity.effectiveVars[mutedKey])
        : Boolean(block.muted);
    return (
      <Suspense key={`vid-${block.id}-${idx}`} fallback={LazyFallback}>
        <VideoNodeBlock
          url={curUrl}
          poster={block.poster}
          loop={curLoop}
          muted={curMuted}
          mediaActive={mediaActive}
          onChangeUrl={(nextUrl) => actions.setVarsLive(entity.id, { [urlKey]: nextUrl })}
          onChangeLoop={(nextLoop) => actions.setVarsLive(entity.id, { [loopKey]: nextLoop ? 'true' : '' })}
          onChangeMuted={(nextMuted) => actions.setVarsLive(entity.id, { [mutedKey]: nextMuted ? 'true' : '' })}
        />
      </Suspense>
    );
  },
};
