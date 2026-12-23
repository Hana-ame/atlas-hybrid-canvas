import { Suspense, lazy } from 'react';
import { forceBackendProxy } from '../../core/runtime/runtimeConfig';
import type { ContentLeafBlock } from '../../core/types';
import { LazyFallback, parseVarBoolean, resolveNodeActions, type BlockRenderer } from '../../canvas/blocks/blockContext';

const ApiPollerBlock = lazy(() =>
  import('../../canvas/blocks/integrations/ApiPollerBlock').then((m) => ({ default: m.ApiPollerBlock }))
);
const GitGatewayBlock = lazy(() =>
  import('../../canvas/blocks/integrations/GitGatewayBlock').then((m) => ({ default: m.GitGatewayBlock }))
);
const PiAgentBlock = lazy(() =>
  import('../../canvas/blocks/integrations/PiAgentBlock').then((m) => ({ default: m.PiAgentBlock }))
);
const MailboxBlock = lazy(() =>
  import('../../canvas/blocks/integrations/MailboxBlock').then((m) => ({ default: m.MailboxBlock }))
);
const EsmPluginBlock = lazy(() =>
  import('../../canvas/blocks/integrations/EsmPluginBlock').then((m) => ({ default: m.EsmPluginBlock }))
);

export const INTEGRATION_BLOCK_RENDERERS: {
  [K in 'api_poller' | 'pi_agent' | 'git_gateway' | 'plugin' | 'mailbox']: BlockRenderer<
    Extract<ContentLeafBlock, { type: K }>
  >;
} = {
  api_poller: (block, ctx) => {
    const { entity, idx, mediaActive } = ctx;
    const actions = resolveNodeActions(ctx);
    const urlKey = block.bindUrl || 'pollUrl';
    const methodKey = block.bindMethod || 'pollMethod';
    const intervalKey = block.bindInterval || 'pollIntervalSec';
    const pathKey = block.bindJsonPath || 'pollJsonPath';
    const proxyKey = block.bindProxy || 'pollUseProxy';
    const enabledKey = block.bindEnabled || 'pollEnabled';

    const curUrl =
      entity.effectiveVars?.[urlKey] !== undefined
        ? String(entity.effectiveVars[urlKey])
        : String(block.url ?? '');
    const curMethod =
      String(entity.effectiveVars?.[methodKey] ?? block.method ?? 'GET').toUpperCase() === 'POST'
        ? 'POST'
        : 'GET';
    const curInterval =
      entity.effectiveVars?.[intervalKey] !== undefined
        ? Number(entity.effectiveVars[intervalKey]) || 10
        : Number(block.intervalSec) || 10;
    const curPath =
      entity.effectiveVars?.[pathKey] !== undefined
        ? String(entity.effectiveVars[pathKey])
        : String(block.jsonPath ?? '');
    const curProxy =
      entity.effectiveVars?.[proxyKey] !== undefined
        ? parseVarBoolean(entity.effectiveVars[proxyKey])
        : block.useProxy !== undefined
          ? Boolean(block.useProxy)
          : forceBackendProxy();
    const curEnabled =
      entity.effectiveVars?.[enabledKey] !== undefined
        ? parseVarBoolean(entity.effectiveVars[enabledKey])
        : Boolean(block.enabled);

    return (
      <Suspense key={`poller-${block.id}-${idx}`} fallback={LazyFallback}>
        <ApiPollerBlock
          url={curUrl}
          method={curMethod}
          intervalSec={curInterval}
          jsonPath={curPath}
          useProxy={curProxy}
          enabled={curEnabled}
          lastValue={entity.effectiveVars?.pollLastValue !== undefined ? String(entity.effectiveVars.pollLastValue) : ''}
          lastStatus={entity.effectiveVars?.pollStatus !== undefined ? String(entity.effectiveVars.pollStatus) : ''}
          lastUpdatedAt={
            entity.effectiveVars?.pollUpdatedAt !== undefined ? String(entity.effectiveVars.pollUpdatedAt) : ''
          }
          mediaActive={mediaActive}
          onChangeUrl={(nextUrl) => actions.setVarsLive(entity.id, { [urlKey]: nextUrl })}
          onChangeMethod={(nextMethod) => actions.setVarsLive(entity.id, { [methodKey]: nextMethod })}
          onChangeInterval={(nextSec) => actions.setVarsLive(entity.id, { [intervalKey]: String(nextSec) })}
          onChangeJsonPath={(nextPath) => actions.setVarsLive(entity.id, { [pathKey]: nextPath })}
          onChangeUseProxy={(nextProxy) => actions.setVarsLive(entity.id, { [proxyKey]: nextProxy ? 'true' : '' })}
          onChangeEnabled={(nextEnabled) => actions.setVarsLive(entity.id, { [enabledKey]: nextEnabled ? 'true' : '' })}
          onPollResult={({ value, status, updatedAt, error }) =>
            actions.commitVars(
              entity.id,
              { pollLastValue: value, pollStatus: status, pollUpdatedAt: updatedAt, pollError: error },
              { propagation: 'render', respectDataLock: true }
            )
          }
        />
      </Suspense>
    );
  },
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

  git_gateway: (block, ctx) => {
    const { entity, idx, mediaActive } = ctx;
    const actions = resolveNodeActions(ctx);
    const baseKey = block.bindBaseUrl || 'gitBaseUrl';
    const repoKey = block.bindSelectedRepo || 'gitRepo';
    const tabKey = block.bindTab || 'gitTab';
    const refreshKey = block.bindAutoRefresh || 'gitAutoRefreshSec';
    const curRefresh =
      entity.effectiveVars?.[refreshKey] !== undefined
        ? Number(entity.effectiveVars[refreshKey]) || 0
        : Number(block.autoRefreshSec) || 0;
    const curBase =
      entity.effectiveVars?.[baseKey] !== undefined
        ? String(entity.effectiveVars[baseKey])
        : String(block.baseUrl ?? '');
    const curRepo =
      entity.effectiveVars?.[repoKey] !== undefined
        ? String(entity.effectiveVars[repoKey])
        : String(block.selectedRepo ?? '');
    const rawTab =
      entity.effectiveVars?.[tabKey] !== undefined
        ? String(entity.effectiveVars[tabKey])
        : String(block.activeTab ?? 'prs');
    const curTab: 'prs' | 'todo' = rawTab === 'todo' ? 'todo' : 'prs';
    return (
      <Suspense key={`gitgw-${block.id}-${idx}`} fallback={LazyFallback}>
        <GitGatewayBlock
          baseUrl={curBase}
          selectedRepo={curRepo}
          activeTab={curTab}
          autoRefreshSec={curRefresh}
          mediaActive={mediaActive}
          onChangeBaseUrl={(next) => actions.setVarsLive(entity.id, { [baseKey]: next })}
          onChangeSelectedRepo={(next) => actions.setVarsLive(entity.id, { [repoKey]: next })}
          onChangeActiveTab={(next) => actions.setVarsLive(entity.id, { [tabKey]: next })}
          onChangeAutoRefreshSec={(nextSec) => actions.setVarsLive(entity.id, { [refreshKey]: String(nextSec) })}
          onSyncState={(patch) =>
            actions.commitVars(entity.id, patch, { propagation: 'render', respectDataLock: true })
          }
        />
      </Suspense>
    );
  },

  plugin: (block, { entity, idx }) => {
    const baseKey = block.bindBaseUrl || 'pluginBaseUrl';
    const entryKey = block.bindEntryUrl || 'pluginEntryUrl';
    const curBase =
      entity.effectiveVars?.[baseKey] !== undefined
        ? String(entity.effectiveVars[baseKey])
        : String(block.baseUrl ?? '/pi/dsh/api');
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
          entryUrl={curEntry || undefined}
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
    const outKey = block.bindOutput || 'out-1';
    const curBox = String(entity.effectiveVars[boxKey] ?? 'default');
    const curIncoming = String(entity.effectiveVars[inKey] ?? entity.effectiveVars['mail_in'] ?? entity.effectiveVars['in-1'] ?? '');
    return (
      <Suspense key={block.id || `mb-${idx}`} fallback={LazyFallback}>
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
              { [outKey]: mailsJson, mailsJson, mailCount: count, lastMailSummary: summary },
              { propagation: 'render', respectDataLock: true }
            )
          }
        />
      </Suspense>
    );
  },
};
