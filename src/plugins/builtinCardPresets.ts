import { defineCardPresetPlugin, type CordisPluginObject } from '../core/cordis';
import { uid } from '../core/presets';

export const BUILTIN_CARD_PRESET_PLUGINS: CordisPluginObject[] = [
  defineCardPresetPlugin({
    name: 'card-preset:approval',
    presetId: 'approval',
    title: '审批确认节点',
    category: '审批',
    createCard: (id = 'card-approval') => ({
      id,
      updatedAt: new Date().toISOString(),
      state: {
        category: '审批',
        title: '审批确认节点',
        color: '#1D4ED8',
        x: 80,
        y: 80,
        autoRecompute: true,
        inputPorts: [{ id: 'in-1', label: '上游申请' }],
        outputPorts: [{ id: 'out-1', label: '审批结果' }],
        contents: [
          { type: 'text', id: 't-1', text: '待主管与部门负责人双重确认' },
          { type: 'input', id: 'i-1', bind: 'comment', placeholder: '填写审批备注' },
          { type: 'slider', id: 's-1', bind: 'threshold', label: '置信阈值', min: 0, max: 100, step: 5, unit: '%' },
          [
            { type: 'button', id: 'b-ok', label: '批准', variant: 'success', fnPath: '/fn/canvas/approval-gate', code: '' },
            { type: 'button', id: 'b-no', label: '驳回', variant: 'danger', code: 'vars.status = "rejected";' },
          ],
        ],
      },
      vars: { comment: '', threshold: 50, status: 'pending' },
    }),
  }),

  defineCardPresetPlugin({
    name: 'card-preset:git',
    presetId: 'git',
    title: 'git card',
    category: '仓库',
    createCard: (id = 'card-git') => ({
      id,
      updatedAt: new Date().toISOString(),
      state: {
        category: '仓库',
        title: 'git card',
        color: '#334155',
        x: 490,
        y: 80,
        autoRecompute: false,
        inputPorts: [{ id: 'in-1', label: '触发' }],
        outputPorts: [{ id: 'out-1', label: 'PR 列表' }],
        contents: [
          { type: 'git_gateway', id: 'g-1', selectedRepo: 'Hana-ame/atlas-hybrid-canvas', activeTab: 'prs' },
          [
            { type: 'button', id: 'gb-1', label: '同步 PR', variant: 'primary', fnPath: '/fn/canvas/task-dedupe', code: '' },
            { type: 'button', id: 'gb-2', label: '检查 CI', variant: 'secondary', code: 'vars.ciChecked = true;' },
          ],
        ],
      },
      vars: { ciChecked: false },
    }),
  }),

  defineCardPresetPlugin({
    name: 'card-preset:pi',
    presetId: 'pi',
    title: 'pi card',
    category: '助手',
    createCard: (id = 'card-pi') => ({
      id,
      updatedAt: new Date().toISOString(),
      state: {
        category: '助手',
        title: 'pi card',
        color: '#7C3AED',
        x: 490,
        y: 350,
        autoRecompute: true,
        inputPorts: [{ id: 'in-1', label: '上下文' }],
        outputPorts: [{ id: 'out-1', label: '输出' }],
        contents: [
          { type: 'pi_agent', id: 'p-1', model: 'pi-runner', promptTemplate: '汇总上游变更并输出结论' },
          { type: 'input', id: 'pi-in', bind: 'prompt', placeholder: '输入提示词' },
          { type: 'button', id: 'pi-run', label: '运行 /pi', variant: 'primary', fnPath: '/fn/setup/check-pi-env', code: '' },
        ],
      },
      vars: { prompt: '' },
    }),
  }),

  defineCardPresetPlugin({
    name: 'card-preset:media',
    presetId: 'media',
    title: '媒体资产卡',
    category: '媒体',
    createCard: (id = uid('card-media')) => ({
      id,
      updatedAt: new Date().toISOString(),
      state: {
        category: '媒体',
        title: '媒体资产卡',
        color: '#0F766E',
        x: 80,
        y: 420,
        autoRecompute: false,
        inputPorts: [{ id: 'in-1', label: '资源' }],
        outputPorts: [{ id: 'out-1', label: 'S3 URL' }],
        contents: [
          { type: 'image', id: 'm-1', src: '', alt: '预览图' },
          { type: 'button', id: 'm-up', label: '上传至 S3', variant: 'primary', fnPath: '/fn/canvas/form-trigger', code: '' },
        ],
      },
      vars: { s3Key: '' },
    }),
  }),
];
