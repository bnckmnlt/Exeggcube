import { memo } from "react";

export type ExeggcubeLogoVariant = "symbol" | "horizontal" | "vertical";

interface ExeggcubeLogoProps {
  variant?: ExeggcubeLogoVariant;
  size?: number;
  height?: number;
  small?: boolean;
  decorative?: boolean;
  label?: string;
  className?: string;
  "data-testid"?: string;
}

const SYMBOL_PATHS = {
  leftEgg:
    "M 49 52 C 61 52, 69 66, 69 90 V 123.52 L 32 102.15 C 29 93, 28 83, 29 74 C 31 59, 39 52, 49 52 Z",
  rightEgg:
    "M 207 52 C 217 52, 225 59, 227 74 C 228 83, 227 93, 224 102.15 L 187 123.52 V 90 C 187 66, 195 52, 207 52 Z",
  heroEgg:
    "M 118 22 L 131 35 L 123 43 L 158 78 L 175 61 C 177 74, 177 87, 176 100 C 175 112, 173 122, 171 131.75 L 128 156.58 L 85 131.75 C 83 122, 81 112, 80 100 C 78 55, 96 25, 118 22 Z",
  heroCap: "M 128 18 C 149 18, 166 29, 175 47 L 158 64 L 137 43 L 145 35 Z",
  leftWall:
    "M 30 114 L 120 165.96 V 236 L 48 194.43 C 37 188.08, 30 184, 30 171 Z",
  rightWall:
    "M 136 165.96 L 226 114 V 171 C 226 184, 219 188.08, 208 194.43 L 136 236 Z",
} as const;

const SMALL_SYMBOL_PATHS = {
  leftEgg:
    "M 46 54 C 58 54, 65 66, 65 88 V 121.36 L 28 100 V 78 C 28 62, 36 54, 46 54 Z",
  rightEgg:
    "M 210 54 C 220 54, 228 62, 228 78 V 100 L 191 121.36 V 88 C 191 66, 198 54, 210 54 Z",
  heroEgg:
    "M 116 20 L 174 78 V 125.44 L 128 152 L 82 125.44 V 88 C 82 48, 96 22, 116 20 Z",
  heroCap: "M 132 16 C 154 17, 170 30, 178 52 L 164 66 L 132 34 Z",
  leftWall: "M 28 116 L 117 167.38 V 238 L 28 186.62 Z",
  rightWall: "M 139 167.38 L 228 116 V 186.62 L 139 238 Z",
} as const;

const WORDMARK_GLYPHS: ReadonlyArray<{ d: string; evenOdd?: boolean }> = [
  { d: "M 0 0 H 58 V 13 H 15 V 37.5 H 51 V 50 H 15 V 75 H 59 V 88 H 0 Z" },
  {
    d: "M 71 0 H 88 L 104.9 29.31 L 121.81 0 H 138.81 L 113.4 44 L 138.81 88 H 121.81 L 104.9 58.69 L 88 88 H 71 L 96.4 44 Z",
  },
  { d: "M 150.81 0 H 208.81 V 13 H 165.81 V 37.5 H 201.81 V 50 H 165.81 V 75 H 209.81 V 88 H 150.81 Z" },
  {
    d: "M 256.81 -1.5 C 273.81 -1.5, 283.81 8, 285.31 23 H 270.31 C 268.81 15, 264.31 11.5, 256.81 11.5 C 245.81 11.5, 240.81 18, 240.81 31 V 57 C 240.81 70, 245.81 76.5, 256.81 76.5 C 265.81 76.5, 271.31 71.5, 271.31 62 V 54 H 256.81 V 42 H 285.81 V 61 C 285.81 78.5, 274.81 89.5, 256.31 89.5 C 236.81 89.5, 225.81 77, 225.81 57 V 31 C 225.81 11, 236.81 -1.5, 256.81 -1.5 Z",
  },
  {
    d: "M 331.81 -1.5 C 348.81 -1.5, 358.81 8, 360.31 23 H 345.31 C 343.81 15, 339.31 11.5, 331.81 11.5 C 320.81 11.5, 315.81 18, 315.81 31 V 57 C 315.81 70, 320.81 76.5, 331.81 76.5 C 340.81 76.5, 346.31 71.5, 346.31 62 V 54 H 331.81 V 42 H 360.81 V 61 C 360.81 78.5, 349.81 89.5, 331.31 89.5 C 311.81 89.5, 300.81 77, 300.81 57 V 31 C 300.81 11, 311.81 -1.5, 331.81 -1.5 Z",
  },
  {
    d: "M 406.81 -1.5 C 423.81 -1.5, 433.81 8, 434.81 24 H 419.81 C 418.81 15, 413.81 11.5, 406.31 11.5 C 395.81 11.5, 390.81 18, 390.81 31 V 57 C 390.81 70, 395.81 76.5, 406.31 76.5 C 413.81 76.5, 418.81 73, 419.81 64 H 434.81 C 433.81 80, 423.81 89.5, 406.81 89.5 C 386.81 89.5, 375.81 77, 375.81 57 V 31 C 375.81 11, 386.81 -1.5, 406.81 -1.5 Z",
  },
  {
    d: "M 449.81 0 H 464.81 V 56 C 464.81 69.5, 470.31 76.5, 479.81 76.5 C 489.31 76.5, 494.81 69.5, 494.81 56 V 0 H 509.81 V 56.5 C 509.81 77.5, 498.31 89.5, 479.81 89.5 C 461.31 89.5, 449.81 77.5, 449.81 56.5 Z",
  },
  {
    d: "M 527.81 0 H 562.81 C 577.81 0, 586.31 7.5, 586.31 21.5 C 586.31 31.5, 581.31 38.5, 572.81 41.5 C 583.31 44, 588.81 52, 588.81 64 C 588.81 79.5, 579.31 88, 563.31 88 H 527.81 Z M 542.81 12.5 V 36.5 H 561.31 C 568.31 36.5, 571.81 32.5, 571.81 24.5 C 571.81 16.5, 568.31 12.5, 561.31 12.5 Z M 542.81 48.5 V 75.5 H 562.81 C 570.31 75.5, 573.81 71, 573.81 62 C 573.81 53, 570.31 48.5, 562.81 48.5 Z",
    evenOdd: true,
  },
  { d: "M 605.81 0 H 663.81 V 13 H 620.81 V 37.5 H 656.81 V 50 H 620.81 V 75 H 664.81 V 88 H 605.81 Z" },
];

function SymbolGroup({
  small = false,
  transform,
}: {
  small?: boolean;
  transform?: string;
}) {
  const p = small ? SMALL_SYMBOL_PATHS : SYMBOL_PATHS;
  return (
    <g transform={transform}>
      <path fill="#A371F7" d={p.leftEgg} />
      <path fill="#A371F7" d={p.rightEgg} />
      <path fill="#A371F7" d={p.heroEgg} />
      <path fill="#E3B341" d={p.heroCap} />
      <path fill="#2F81F7" d={p.leftWall} />
      <path fill="#2F81F7" d={p.rightWall} />
    </g>
  );
}

function WordmarkGroup({ transform }: { transform: string }) {
  return (
    <g fill="currentColor" transform={transform}>
      {WORDMARK_GLYPHS.map((g, i) => (
        <path
          key={i}
          fillRule={g.evenOdd ? "evenodd" : undefined}
          d={g.d}
        />
      ))}
    </g>
  );
}

export const ExeggcubeLogo = memo(function ExeggcubeLogo({
  variant = "symbol",
  size = 20,
  height,
  small,
  decorative = false,
  label = "Exeggcube",
  className,
  "data-testid": testId,
}: ExeggcubeLogoProps) {
  const a11yProps = decorative
    ? { "aria-hidden": true as const }
    : { role: "img" as const, "aria-label": label };

  if (variant === "horizontal") {
    const h = height ?? 24;
    const w = Math.round((h * 923) / 256);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 923 256"
        width={w}
        height={h}
        className={className}
        data-testid={testId}
        {...a11yProps}
      >
        <SymbolGroup small={small ?? h <= 20} />
        <WordmarkGroup transform="translate(260 85) scale(0.9545)" />
      </svg>
    );
  }

  if (variant === "vertical") {
    const h = height ?? 76;
    const w = Math.round((h * 600) / 362);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 600 362"
        width={w}
        height={h}
        className={className}
        data-testid={testId}
        {...a11yProps}
      >
        <SymbolGroup small={small} transform="translate(191.2 18) scale(0.85)" />
        <WordmarkGroup transform="translate(43.14 258) scale(0.7727)" />
      </svg>
    );
  }

  const s = height ?? size;
  const useSmall = small ?? s <= 22;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 256 256"
      width={s}
      height={s}
      className={className}
      data-testid={testId}
      {...a11yProps}
    >
      <SymbolGroup small={useSmall} />
    </svg>
  );
});
