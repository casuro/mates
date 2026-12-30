import { useCallback, useRef, useState } from "react";
import type { FlatList, LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { useHeaderHeight } from "expo-router/react-navigation";

// A list that opens at its end and stays there, as a conversation does. It
// is drawn in order, top to bottom, rather than as a flipped list: iOS 26
// blurs what scrolls under the header, and on a flipped list that blur
// lands on the whole thread. So the list is placed at its end once its
// first rows are measured, and shown only then. After that it follows new
// rows while the reader is at the bottom, leaves them alone when they have
// scrolled up, and goes to the end when asked (the reader's own message).

/** Within this of the end counts as being at the bottom. */
const NEAR_END = 120;

export function useEndPinned<Row>() {
  const list = useRef<FlatList<Row>>(null);
  const [placed, setPlaced] = useState(false);
  const atEnd = useRef(true);
  const follow = useRef(false);
  const header = useHeaderHeight();
  const size = useRef({ content: 0, list: 0 });

  // The list learns its new length just after it reports it, so a scroll
  // asked for in the report itself would stop at the old end, one line
  // short of a reply that is still growing. It is asked for a frame later.
  // Rows that all fit below the header stay there: the end the list goes to
  // counts from its top, which is under the header.
  const toEnd = useCallback(
    (animated: boolean) => {
      requestAnimationFrame(() => {
        if (size.current.content + header > size.current.list) list.current?.scrollToEnd({ animated });
      });
    },
    [header],
  );

  const onContentSizeChange = useCallback((_width: number, height: number) => {
    size.current.content = height;
    if (!placed) {
      toEnd(false);
      setPlaced(true);
    } else if (follow.current) {
      follow.current = false;
      toEnd(true);
    } else if (atEnd.current) {
      toEnd(false);
    }
  }, [placed, toEnd]);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement, contentInset } = event.nativeEvent;
    const end = contentSize.height + contentInset.bottom - layoutMeasurement.height;
    atEnd.current = contentOffset.y >= end - NEAR_END;
  }, []);

  /** The next change in length scrolls to the end, wherever the reader is. */
  const followNext = useCallback(() => {
    follow.current = true;
  }, []);

  /** Rows are about to be added above: stay where the reader is. */
  const holdPlace = useCallback(() => {
    atEnd.current = false;
  }, []);

  /** The list itself got shorter or taller (a call, the keyboard): the end stays in view. */
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    size.current.list = event.nativeEvent.layout.height;
    if (placed && atEnd.current) toEnd(false);
  }, [placed, toEnd]);

  return { list, placed, onContentSizeChange, onLayout, onScroll, followNext, holdPlace };
}
