import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as vocab from "@/lib/vocab";
import Vocab from "@/pages/Vocab";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));

const createVocabCard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/vocab", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vocab")>()),
  getVocabStats: vi.fn(),
  getVocabSession: vi.fn(),
  listVocabCards: vi.fn(),
  getVocabSettings: vi.fn(),
  createVocabCard,
}));

const renderVocab = () =>
  render(
    <MemoryRouter>
      <Vocab />
    </MemoryRouter>,
  );

const openAddTab = async () => {
  renderVocab();
  fireEvent.click(await screen.findByRole("tab", { name: "vocab.add" }));
  await screen.findByText("vocab.definition");
};

const textboxes = () => screen.getAllByRole("textbox");

const fill = async (values: { term?: string; phonetic?: string; definition?: string; example?: string }) => {
  // Add form order: term, phonetic, definition, example, notes, tags.
  const [term, phonetic, definition, example] = textboxes();
  if (values.term !== undefined) fireEvent.change(term, { target: { value: values.term } });
  if (values.phonetic !== undefined) fireEvent.change(phonetic, { target: { value: values.phonetic } });
  if (values.definition !== undefined) fireEvent.change(definition, { target: { value: values.definition } });
  if (values.example !== undefined) fireEvent.change(example, { target: { value: values.example } });
};

const pressModS = (target: EventTarget = window, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  createVocabCard.mockResolvedValue({});
  vi.mocked(vocab.getVocabStats).mockResolvedValue({ total: 0, new: 0, learning: 0, review: 0, due: 0 });
  vi.mocked(vocab.getVocabSession).mockResolvedValue([]);
  vi.mocked(vocab.listVocabCards).mockResolvedValue([]);
  vi.mocked(vocab.getVocabSettings).mockResolvedValue({
    enabled: false,
    baseUrl: "",
    model: "",
    prompt: "",
    apiKeyMasked: "",
    configured: false,
  });
});

describe("Vocab add tab Mod+S save", () => {
  it("saves with Cmd+S from the term field when there is a term and a definition", async () => {
    await openAddTab();
    await fill({ term: "apple", definition: "a fruit" });
    const event = pressModS(textboxes()[0]);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(createVocabCard).toHaveBeenCalledTimes(1));
    expect(createVocabCard.mock.calls[0][0]).toMatchObject({ term: "apple", definition: "a fruit" });
  });

  it("also saves with Ctrl+S, and from a textarea", async () => {
    await openAddTab();
    await fill({ term: "apple", definition: "a fruit" });
    const event = pressModS(textboxes()[2], { metaKey: false, ctrlKey: true, key: "S" });
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(createVocabCard).toHaveBeenCalledTimes(1));
  });

  it("does not save without a term", async () => {
    await openAddTab();
    await fill({ definition: "a fruit" });
    const event = pressModS();
    expect(event.defaultPrevented).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(createVocabCard).not.toHaveBeenCalled();
  });

  it("does not save without a definition, even with other info filled", async () => {
    await openAddTab();
    await fill({ term: "apple", phonetic: "/x/", example: "An apple." });
    pressModS();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(createVocabCard).not.toHaveBeenCalled();
  });

  it("does not submit twice while a save is in flight", async () => {
    let resolveSave: (value: unknown) => void = () => {};
    createVocabCard.mockImplementation(() => new Promise((resolve) => (resolveSave = resolve)));
    await openAddTab();
    await fill({ term: "apple", definition: "a fruit" });
    pressModS();
    await waitFor(() => expect(createVocabCard).toHaveBeenCalledTimes(1));
    pressModS();
    pressModS();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(createVocabCard).toHaveBeenCalledTimes(1);
    resolveSave({});
  });

  it("ignores Mod+Shift+S, Alt combinations and IME composition", async () => {
    await openAddTab();
    await fill({ term: "apple", definition: "a fruit" });
    pressModS(window, { shiftKey: true });
    pressModS(window, { altKey: true });
    pressModS(window, { isComposing: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(createVocabCard).not.toHaveBeenCalled();
  });

  it("does not trigger on other tabs", async () => {
    renderVocab();
    await screen.findByRole("tab", { name: "vocab.add" });
    const event = pressModS();
    expect(event.defaultPrevented).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: "vocab.library" }));
    pressModS();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(createVocabCard).not.toHaveBeenCalled();
  });
});
