import type { ReactNode } from 'react';
import { useId } from 'react';

function show(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.showModal();
  return () => dialog.close();
}

/** Asks before removing a stored definition. Rendered while a removal is pending. */
export function RemoveDialog(props: {
  readonly title: string;
  readonly children: ReactNode;
  readonly confirmLabel: string;
  readonly confirmTestId: string;
  readonly busy?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const id = useId();
  return (
    <dialog
      className="card agent-remove-dialog"
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-impact`}
      ref={show}
      onCancel={props.onCancel}
    >
      <strong id={`${id}-title`}>{props.title}</strong>
      <p id={`${id}-impact`}>{props.children}</p>
      <div className="row">
        <button type="button" onClick={props.onCancel}>
          取消
        </button>
        <button
          type="button"
          className="danger"
          data-testid={props.confirmTestId}
          disabled={props.busy ?? false}
          onClick={props.onConfirm}
        >
          {props.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
