import { Suspense, lazy } from 'react';
import type { ContentLeafBlock } from '../../../core/types';
import { LazyFallback, parseVarBoolean, resolveNodeActions, type BlockRenderer } from '../../blocks/blockContext';

const PiAgentBlock = lazy(() =>
  import('../../blocks/integrations/PiAgentBlock').then((m) => ({ default: m.PiAgentBlock }))
);
const MailboxBlock = lazy(() =>
  import('../../blocks/integrations/MailboxBlock').then((m) => ({ default: m.MailboxBlock }))
);
const EsmPluginBlock = lazy(() =>
  import('../../blocks/integrations/EsmPluginBlock').then((m) => ({ default: m.EsmPluginBlock }))
);

export const INTEGRATION_BLOCK_RENDERERS: {
  [K in 'pi_agent' | 'plugin' | 'mailbox']: BlockRenderer<
    Extract<ContentLeafBlock, { type: K }>
  >;
} = {
  pi_agent: (block, ctx) => {
    const { entity, idx } = ctx;
    const actions = resolveNodeActions(ctx);
    const baseKey = block.bindBaseUrl || 'piBaseUrl';
    const curBase =
      entity.effectiveVars?.[baseKey] !== undefined
        ? String(entity.effectiveVars[baseKey])
        : String(block.baseUrl ?? '');
    const rawPublic = entity.effectiveVars?.piPublicEnabled ?? block.publicEnabled ?? false;
    const rawPorts = entity.effectiveVars?.piAllowedInputPorts ?? block.allowedInputPorts;
    const allowedInputPorts = Array.isArray(rawPorts)
      ? rawPorts.map((p) => String(p))
      : typeof rawPorts === 'string' && rawPorts.trim()
        ? rawPorts.split(',').map((s) => s.trim()).filter(Boolean)
        : ['prompt'];
    return (
      <Suspense key={`pi-agent-${block.id}-${idx}`} fallback={LazyFallback}>
        <PiAgentBlock
          nodeId={entity.id}
          baseUrl={curBase}
          publicEnabled={parseVarBoolean(rawPublic)}
          allowedInputPorts={allowedInputPorts}
          provider={String(entity.effectiveVars?.piProvider ?? block.provider ?? '')}
          model={String(entity.effectiveVars?.piModel ?? block.model ?? '')}
          upstreamInput={entity.effectiveVars?.input !== undefined ? String(entity.effectiveVars.input) : ''}
          lastStatus={entity.effectiveVars?.piLastStatus !== undefined ? String(entity.effectiveVars.piLastStatus) : ''}
          lastOutput={entity.effectiveVars?.piLastOutput !== undefined ? String(entity.effectiveVars.piLastOutput) : ''}
          lastUpdatedAt={entity.effectiveVars?.piUpdatedAt !== undefined ? String(entity.effectiveVars.piUpdatedAt) : ''}
          onChangeBaseUrl={(next) => actions.setVarsLive(entity.id, { [baseKey]: next })}
          onRunResult={({ status, output, updatedAt, error }) =>
            actions.commitVars(
              entity.id,
              { piLastStatus: status, piLastOutput: output, output, piUpdatedAt: updatedAt, piError: error },
              { propagation: 'render', respectDataLock: true }
            )
          }
        />
      </Suspense>
    );
  },

  plugin: (block, ctx) => {
    const { entity, idx } = ctx;
    const baseKey = block.bindBaseUrl || 'pluginBaseUrl';
    const entryKey = block.bindEntryUrl || 'pluginEntryUrl';
    const curBase =
      entity.effectiveVars?.[baseKey] !== undefined
        ? String(entity.effectiveVars[baseKey])
        : String(block.baseUrl ?? '');
    const curEntry =
      entity.effectiveVars?.[entryKey] !== undefined
        ? String(entity.effectiveVars[entryKey])
        : String(block.entryUrl ?? '');
    return (
      <Suspense key={`plugin-${block.id}-${idx}`} fallback={LazyFallback}>
        <EsmPluginBlock
          nodeId={entity.id}
          pluginId={block.pluginId}
          title={block.title}
          baseUrl={curBase}
          apiPath={block.apiPath}
          entryUrl={curEntry}
          config={block.config}
        />
      </Suspense>
    );
  },

  mailbox: (block, ctx) => {
    const { entity, idx, mediaActive } = ctx;
    const actions = resolveNodeActions(ctx);
    const boxKey = block.bindBox || 'boxId';
    const inKey = block.bindIncoming || 'mailIn';
    const outKey = block.bindOutput || 'mailsJson';
    const curBox =
      entity.effectiveVars?.[boxKey] !== undefined
        ? String(entity.effectiveVars[boxKey])
        : 'default';
    const curIncoming =
      entity.effectiveVars?.[inKey] !== undefined ? String(entity.effectiveVars[inKey]) : '';
    return (
      <Suspense key={`mailbox-${block.id}-${idx}`} fallback={LazyFallback}>
        <MailboxBlock
          nodeId={entity.id}
          boxId={curBox}
          incomingMailRaw={curIncoming}
          pollIntervalMs={block.pollIntervalMs ?? 2500}
          active={mediaActive}
          onChangeBoxId={(nextBox) => actions.setVarsLive(entity.id, { [boxKey]: nextBox })}
          onSyncMails={(mailsJson, summary, count) =>
            actions.commitVars(
              entity.id,
              { [outKey]: mailsJson, mailCount: count, text: summary },
              { propagation: 'render', respectDataLock: true }
            )
          }
        />
      </Suspense>
    );
  },
};
