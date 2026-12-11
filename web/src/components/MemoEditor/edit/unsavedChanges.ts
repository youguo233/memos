import { equals } from "@bufbuild/protobuf";
import { isEqual } from "lodash-es";
import { getEditorReferenceRelations } from "@/components/MemoMetadata/Relation/relationHelpers";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { LocationSchema } from "@/types/proto/api/memo_service_pb";
import type { EditorState } from "./state";

/** What an editing session held when it opened, or last accepted as its starting point. */
export interface EditBaseline {
  content: string;
  metadata: EditorState["metadata"];
  timestamps: EditorState["timestamps"];
  localFiles: EditorState["localFiles"];
}

export const captureBaseline = ({ content, metadata, timestamps, localFiles }: EditorState): EditBaseline => ({
  content,
  metadata,
  timestamps,
  localFiles,
});

const sameTime = (left?: Date, right?: Date) => left?.getTime() === right?.getTime();

const sameLocation = (left: EditorState["metadata"]["location"], right: EditorState["metadata"]["location"]) =>
  left === right || (!!left && !!right && equals(LocationSchema, left, right));

const sameAttachments = (left: EditorState["metadata"]["attachments"], right: EditorState["metadata"]["attachments"]) =>
  left === right || (left.length === right.length && left.every((attachment, index) => equals(AttachmentSchema, attachment, right[index])));

/** Whether the session differs from its baseline in anything a save would write. */
export function hasUnsavedChanges(state: EditorState, baseline: EditBaseline, memoName?: string): boolean {
  if (state.content !== baseline.content) return true;
  if (state.metadata.visibility !== baseline.metadata.visibility) return true;
  if ((state.metadata.space || undefined) !== (baseline.metadata.space || undefined)) return true;
  if (!sameAttachments(state.metadata.attachments, baseline.metadata.attachments)) return true;
  if (!sameLocation(state.metadata.location, baseline.metadata.location)) return true;
  if (
    !isEqual(
      getEditorReferenceRelations(state.metadata.relations, memoName),
      getEditorReferenceRelations(baseline.metadata.relations, memoName),
    )
  ) {
    return true;
  }
  if (!sameTime(state.timestamps.createTime, baseline.timestamps.createTime)) return true;
  if (!sameTime(state.timestamps.updateTime, baseline.timestamps.updateTime)) return true;
  if (state.localFiles.length !== baseline.localFiles.length) return true;
  if (state.localFiles.some((file, index) => file !== baseline.localFiles[index])) return true;
  return false;
}
