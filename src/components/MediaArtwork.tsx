import { useId } from "react";

/** A local film frame. The loupe magnifies the very same artwork, so WebKit
 * needs neither a snapshot of the window nor a continuously running canvas. */
export function MediaArtwork({ audio }: { audio: boolean }) {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  return (
    <svg className="media-art" viewBox="0 0 224 160" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id + "-sky"} x2="0.85" y2="1">
          <stop stopColor="#3562db" />
          <stop offset=".48" stopColor="#6db5ff" />
          <stop offset=".76" stopColor="#ffdfcf" />
          <stop offset="1" stopColor="#f59d93" />
        </linearGradient>
        <linearGradient id={id + "-jade"} x2="1" y2="1">
          <stop stopColor="#96f5f4" /><stop offset="1" stopColor="#149fe9" />
        </linearGradient>
        <linearGradient id={id + "-iris"} x2=".3" y2="1">
          <stop stopColor="#c4a3ff" /><stop offset="1" stopColor="#5754e8" />
        </linearGradient>
        <linearGradient id={id + "-lake"} x2="0" y2="1">
          <stop stopColor="#b3ebff" /><stop offset="1" stopColor="#3479ed" />
        </linearGradient>
        <linearGradient id={id + "-glaze"} x2=".5" y2="1">
          <stop stopColor="white" stopOpacity=".66" /><stop offset=".5" stopColor="white" stopOpacity=".07" />
          <stop offset=".92" stopColor="#bedfff" stopOpacity=".34" /><stop offset="1" stopColor="white" stopOpacity=".85" />
        </linearGradient>
        <clipPath id={id + "-frame"}><rect x="39" y="40" width="146" height="100" rx="20" /></clipPath>
        <clipPath id={id + "-lens"}><circle cx="112" cy="90" r="31" /></clipPath>
        <g id={id + "-scene"}>
          <rect x="39" y="40" width="146" height="100" fill={paint(audio ? "iris" : "sky")} />
          {audio ? (
            <g stroke="white" strokeWidth="4.5" strokeLinecap="round">
              {[5, 12, 22, 11, 33, 17, 38, 56, 23, 40, 18, 30, 12, 22, 9, 4].map((h, i) =>
                <path key={i} d={`M${52 + i * 8} ${90 - h / 2}v${h}`} opacity={1 - Math.abs(i - 7.5) / 11} />)}
            </g>
          ) : (
            <>
              <circle cx="151" cy="71" r="10" fill="#fff9e7" />
              <path d="M39 104 74 69 88 84 106 66 129 86 138 81 167 99H39Z" fill="#c5dfff" />
              <path d="M39 101 75 74 94 96 118 81 139 101 185 75V120H39Z" fill="#568aed" />
              <path d="M39 71 53 76 82 103 111 111 39 117Z" fill="#244eab" />
              <path d="M39 107H185V140H39Z" fill={paint("lake")} />
              <path d="M39 95Q56 98 76 110L95 112 39 122ZM185 85Q169 90 157 102L126 115 159 116 185 123Z" fill="#2254b0" />
              <path d="M39 103 67 113 57 118 39 122ZM185 106 167 112 150 121 122 124 146 128 177 140H185Z" fill="#183985" />
              <path d="M124 119h12m-35 4h17m-39 4h25m6 5h9" stroke="#e6faff" strokeLinecap="round" opacity=".65" />
            </>
          )}
        </g>
      </defs>
      <g stroke="white" strokeOpacity=".74" strokeWidth="1.3">
        <rect className="media-art__back" x="48" y="23" width="143" height="99" rx="20" fill={paint("iris")} />
        <rect className="media-art__middle" x="32" y="27" width="149" height="101" rx="20" fill={paint("jade")} />
      </g>
      <g clipPath={paint("frame")}><use href={`#${id}-scene`} /></g>
      <rect x="39" y="40" width="146" height="100" rx="20" fill="none" stroke="white" strokeOpacity=".76" strokeWidth="1.4" />
      <g clipPath={paint("lens")}>
        <use className="media-art__zoom" href={`#${id}-scene`} />
        <circle cx="112" cy="90" r="31" fill={paint("glaze")} />
      </g>
      <circle cx="112" cy="90" r="31" stroke="white" strokeOpacity=".8" fill="none" strokeWidth="1.6" />
      {!audio && <path d="M103 78Q103 74 107 76L129 88Q132 90 129 92L107 105Q103 107 103 102Z" fill="white" />}
    </svg>
  );
}
