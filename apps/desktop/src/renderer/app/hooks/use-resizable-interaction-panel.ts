import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

const minimumHeight = 180;
const fallbackHeight = 520;
const workspaceMinimumHeight = 260;

export function useResizableInteractionPanel(resetKey: string) {
  const editorRef = useRef<HTMLElement>(null);
  const resizeRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    maxHeight: number;
  }>();
  const initializedRef = useRef(false);
  const [height, setHeight] = useState(fallbackHeight);
  const [limit, setLimit] = useState(fallbackHeight);
  const [resizing, setResizing] = useState(false);

  const availableMaxHeight = () => {
    const layoutHeight = editorRef.current?.getBoundingClientRect().height ?? 0;
    return Math.max(minimumHeight, layoutHeight - workspaceMinimumHeight || fallbackHeight);
  };

  useLayoutEffect(() => {
    if (!editorRef.current) return;
    const syncLimit = (useDefault: boolean) => {
      const nextLimit = availableMaxHeight();
      setLimit(nextLimit);
      setHeight((current) => useDefault
        ? nextLimit
        : Math.max(minimumHeight, Math.min(current, nextLimit)));
    };
    syncLimit(!initializedRef.current);
    initializedRef.current = true;
    const observer = new ResizeObserver(() => syncLimit(false));
    observer.observe(editorRef.current);
    return () => observer.disconnect();
  }, [resetKey]);

  const beginResize = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const maxHeight = availableMaxHeight();
    setLimit(maxHeight);
    resizeRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: height,
      maxHeight,
    };
    setResizing(true);
  };

  const moveResize = (event: PointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    const nextHeight = resize.startHeight - (event.clientY - resize.startY);
    setHeight(Math.max(minimumHeight, Math.min(resize.maxHeight, nextHeight)));
  };

  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    cancelResize();
  };

  const resizeWithKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const direction = event.key === "ArrowUp" ? 1 : -1;
    const maxHeight = availableMaxHeight();
    setLimit(maxHeight);
    setHeight((current) => Math.max(minimumHeight, Math.min(maxHeight, current + direction * 20)));
  };

  const cancelResize = () => {
    resizeRef.current = undefined;
    setResizing(false);
  };

  return {
    editorRef,
    height,
    limit,
    resizing,
    minimumHeight,
    beginResize,
    moveResize,
    endResize,
    resizeWithKeyboard,
    cancelResize,
  };
}

