import { Rect, Svg } from "react-native-svg";

/** Green–white–green, drawn rather than emoji so Android renders it too. */
export function NigeriaFlag({ width = 24 }: { width?: number }) {
  return (
    <Svg width={width} height={width / 1.5} viewBox="0 0 30 20">
      <Rect x="0" y="0" width="10" height="20" fill="#008751" />
      <Rect x="10" y="0" width="10" height="20" fill="#FFFFFF" />
      <Rect x="20" y="0" width="10" height="20" fill="#008751" />
    </Svg>
  );
}
