// @vitest-environment jsdom
import { fireEvent, getByLabelText, getByRole } from "@testing-library/dom";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ResponsibilityWorkspace } from "../../src/client/proactive/ResponsibilityWorkspace.js";
import { botCreateSchema, botSchema } from "../../src/shared/schema.js";
import {
	capabilities,
	type ProactiveStatus,
} from "../../src/shared/proactive/protocol.js";
import type {
	ResponsibilityMutationRequest,
	ResponsibilityMutationResult,
} from "../../src/shared/proactive/responsibility.js";

type Props = ComponentProps<typeof ResponsibilityWorkspace>;
const currentBot = botSchema.parse({
	...botCreateSchema.parse({ id: "selected-bot", name: "Selected Bot" }),
	schemaVersion: 1,
	createdAt: 1,
	updatedAt: 8,
});
const status: ProactiveStatus = {
	state: "ready",
	capabilities: { ...capabilities, directExecution: true },
	directRoute: { provider: "approved-provider", model: "approved-model" },
	localFeed: "ready",
	localFeedScope: {
		id: `ci:${"a".repeat(64)}`,
		generation: 7,
		repository: "approved/repository",
		branch: "approved-branch",
	},
	actionScopes: [
		{
			action: "repair-workspace",
			digest: "b".repeat(64),
			title: "Native repair",
		},
		{
			action: "repair-workspace",
			digest: "c".repeat(64),
			title: "Approved external repair",
		},
	],
};
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const close of cleanups.splice(0)) await close();
});
async function mount(response: ProactiveStatus = status) {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	const list = vi.fn(async () => []);
	const mutate = vi.fn(
		async (
			_request: ResponsibilityMutationRequest,
		): Promise<ResponsibilityMutationResult> => ({
			kind: "rejected",
			code: "stale",
		}),
	);
	const props: Props = {
		bot: currentBot,
		actions: { list, mutate },
		status: response,
		loading: false,
		failed: false,
		refresh: vi.fn(async () => {}),
		t: ((key: string) => key) as Props["t"],
	};
	await act(async () => {
		root.render(<ResponsibilityWorkspace {...props} />);
	});
	cleanups.push(async () => {
		await act(async () => root.unmount());
		container.remove();
	});
	return { container, root, props, list, mutate };
}
const click = async (container: HTMLElement, name: string) =>
	act(async () => {
		fireEvent.click(getByRole(container, "button", { name }));
	});
const change = async (container: HTMLElement, label: string, value: string) =>
	act(async () => {
		fireEvent.change(getByLabelText(container, label), { target: { value } });
	});

test("workspace binds the selected Bot generation and only Host supplied source, model and repair configuration", async () => {
	const { container, list, mutate } = await mount();
	expect(list).toHaveBeenCalledWith({ botId: currentBot.id, botCreatedAt: 1 });
	await click(container, "responsibility.create");
	await change(container, "responsibility.action", "repair-workspace");
	expect(
		[
			...getByLabelText<HTMLSelectElement>(container, "responsibility.action")
				.options,
		].map((option) => option.value),
	).toEqual(["inspect-ci-result", "repair-workspace"]);
	await change(container, "responsibility.scope", "c".repeat(64));
	await click(container, "responsibility.save");
	expect(mutate).toHaveBeenCalledTimes(1);
	expect(mutate.mock.calls[0]?.[0].mutation).toMatchObject({
		kind: "create",
		owner: { botId: currentBot.id, botCreatedAt: 1 },
		draft: {
			source: status.localFeedScope,
			actionScopeDigest: "c".repeat(64),
			target: {
				bot: { botId: currentBot.id, botCreatedAt: 1 },
				botUpdatedAt: 8,
				provider: "approved-provider",
				model: "approved-model",
			},
		},
	});
});

test("unavailable or revoked Host context keeps management visible and blocks new responsibility creation", async () => {
	const { container, list } = await mount({
		...status,
		localFeed: "revoked",
	});
	expect(list).toHaveBeenCalled();
	expect(
		getByRole<HTMLButtonElement>(container, "button", {
			name: "responsibility.create",
		}).disabled,
	).toBe(true);
	expect(container.textContent).toContain("responsibility.contextUnavailable");
});

test("a ready Host without a configured source says so instead of reporting an unreadable source", async () => {
	// Live test 2026-12-02: turning on follow-ups showed "source context unavailable" with nothing configured.
	const { container } = await mount({ ...status, localFeedScope: undefined });
	expect(container.textContent).toContain("responsibility.noSource");
	expect(container.textContent).not.toContain("responsibility.contextUnavailable");
});

test("changing Bot keeps source and creation controls bound to the new owner", async () => {
	const { container, root, props } = await mount();
	await act(async () => {
		root.render(
			<ResponsibilityWorkspace
				{...props}
				bot={{ ...currentBot, id: "replacement-bot", createdAt: 9 }}
				status={{ ...status, localFeed: "revoked" }}
			/>,
		);
	});
	expect(
		getByRole<HTMLButtonElement>(container, "button", {
			name: "responsibility.create",
		}).disabled,
	).toBe(true);
	expect(props.actions.list).toHaveBeenLastCalledWith({
		botId: "replacement-bot",
		botCreatedAt: 9,
	});
});

test.each(["off", "suggest"] as const)("saves %s without a model route while auto stays disabled", async mode => {
	const { container, mutate } = await mount({
		...status,
		capabilities: { ...status.capabilities, directExecution: false },
		directRoute: undefined,
		actionScopes: undefined,
	});
	await click(container, "responsibility.create");
	const modePicker = getByLabelText<HTMLSelectElement>(container, "responsibility.mode");
	expect([...modePicker.options].find(option => option.value === "auto")?.disabled).toBe(true);
	await change(container, "responsibility.mode", mode);
	await click(container, "responsibility.save");
	expect(mutate).toHaveBeenCalledTimes(1);
	expect(mutate.mock.calls[0]?.[0].mutation).toMatchObject({
		kind: "create",
		draft: {
			mode, action: "inspect-ci-result",
			target: { bot: { botId: currentBot.id, botCreatedAt: 1 }, botUpdatedAt: 8 },
		},
	});
	const mutation = mutate.mock.calls[0]?.[0].mutation;
	expect(mutation && "draft" in mutation && "provider" in mutation.draft.target).toBe(false);
});
