import { describe, expect, it } from 'vitest';
import {
  assistantProposals,
  commandRoutes,
  commandTypes,
  graphOperations,
  type Operation,
  operationCatalog,
  operationFields,
  operationTools,
  requiredPacks,
  toolName,
  toolPacks,
  visibleOperations,
} from '../index.js';

describe('operation catalog', () => {
  it('[CMD-O01] publishes a distinct name and complete input contract for every tool', () => {
    const operations = Object.keys(operationCatalog) as Operation[];
    const tools = operationTools(toolPacks);
    expect(new Set(tools.map((t) => t.name)).size).toBe(operations.length);
    for (const op of operations) {
      const tool = tools.find((t) => t.name === toolName(op))!;
      const keys = operationFields(op).map((field) => field.replace(/\?$/, ''));
      expect(Object.keys(tool.inputSchema.properties), op).toEqual(keys);
      expect(tool.inputSchema.required, op).toEqual(operationFields(op).filter((f) => !f.endsWith('?')));
    }
    expect(commandRoutes.map((row) => row.command)).toEqual(commandTypes);
    for (const { command, direct, request } of commandRoutes) {
      expect(direct || request, command).toBeTruthy();
      for (const route of [direct, request]) if (route) expect(operations).toContain(route);
    }
  });
  it('[CMD-O06] hides composite tools when a required pack is missing', () => {
    for (const op of visibleOperations(toolPacks)) {
      const packs = requiredPacks(op);
      expect(visibleOperations(packs)).toContain(op);
      for (const p of packs)
        if (p !== 'view') expect(visibleOperations(packs.filter((k) => k !== p)), op).not.toContain(op);
    }
    expect(visibleOperations([])).toEqual(visibleOperations(['view']));
  });
  it('[CMD-O13] keeps graph batches and proposal metadata consistent', () => {
    const names = assistantProposals.map((p) => p.operation);
    expect(new Set(names).size).toBe(names.length);
    for (const op of graphOperations) expect(operationCatalog[op][0]).toBe('draft');
    for (const proposal of assistantProposals) {
      const fields = proposal.fields.map((k) => k.replace(/\?$/, ''));
      expect(new Set(fields).size, proposal.operation).toBe(fields.length);
      expect(fields).not.toContain('operationId');
    }
  });
});
