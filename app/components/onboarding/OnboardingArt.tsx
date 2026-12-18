export const ART = "/onboarding/figma";

function Help() {
  return <img className="o-i13" src={`${ART}/question.svg`} alt="" />;
}

function Slider({ right, fill, knob, art }: { right: string; fill: string; knob: string; art: string }) {
  return (
    <div className="o-slider">
      <div className="o-track">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <i key={i} />
        ))}
        <b className="o-fill" style={{ right: fill }} />
      </div>
      <div className="o-knobs" style={{ right }}>
        <img className="o-knob" style={{ right: knob }} src={`${ART}/${art}.svg`} alt="" />
      </div>
    </div>
  );
}

/** A picture of the order ticket, not a working one. */
export function Ticket() {
  return (
    <div aria-hidden>
      <div className="o-ticket">
        <div className="o-col">
          <div className="o-tabs o-orb">
            <div className="o-act">Market</div>
            <div>Limit</div>
            <div>Trigger</div>
          </div>
          <div className="o-t-title o-px8">
            <div className="o-pair o-orb">
              <span className="o-trim">Long BTC-PERP</span>
              <img className="o-i13" style={{ opacity: 0.5 }} src={`${ART}/question.svg`} alt="" />
            </div>
            <p className="o-small o-sat">
              <span className="o-mute">Bid</span> $61,631.60 · <span className="o-mute">Ask</span> $61,635.30
            </p>
          </div>
          <div className="o-amount o-px8 o-sat">
            <p className="o-trim">$602.00</p>
            <span className="o-sw">
              <img className="o-i13" src={`${ART}/arrows-down-up.svg`} alt="" />
            </span>
          </div>
          <div className="o-slider-row o-px8" style={{ width: 294.893 }}>
            <Slider right="79.83%" fill="calc(79.83% + .49px)" knob="-8.01px" art="knob-size" />
            <div className="o-val o-small o-sat">
              <span style={{ opacity: 0.5 }}>20</span>
              <span>%</span>
            </div>
          </div>
          <div className="o-lev o-px8">
            <div className="o-row">
              <div className="o-lab">
                <span className="o-small o-sat">Leverage</span>
              </div>
              <div className="o-row" style={{ gap: 8.146 }}>
                <span className="o-small o-sat o-under">Isolated 22x</span>
                <img
                  className="o-i13"
                  style={{ opacity: 0.6, transform: "rotate(180deg)" }}
                  src={`${ART}/caret.svg`}
                  alt=""
                />
              </div>
            </div>
            <div className="o-slider-row" style={{ width: 278.601 }}>
              <Slider right="60.49%" fill="calc(60.49% + .17px)" knob="-8.13px" art="knob-leverage" />
              <div className="o-val o-small o-sat" style={{ textTransform: "none" }}>
                <span style={{ opacity: 0.5 }}>20</span>
                <span>x</span>
              </div>
            </div>
            <div className="o-row">
              <div className="o-lab">
                <span className="o-small o-sat">Est. margin required</span>
                <Help />
              </div>
              <span className="o-small o-sat">$0.09 USDG</span>
            </div>
            <div className="o-row">
              <div className="o-lab">
                <span className="o-small o-sat">Isolated margin available</span>
                <Help />
              </div>
              <span className="o-small o-sat" style={{ opacity: 0.6 }}>
                $4.08 USDG
              </span>
            </div>
          </div>
          <div className="o-divider" />
          <div className="o-tp o-px8">
            <div className="o-row">
              <div className="o-row" style={{ gap: 18.736 }}>
                <div className="o-check">
                  <i className="o-box" />
                  <span className="o-small o-sat">Reduce only</span>
                </div>
                <div className="o-check">
                  <i className="o-box" />
                  <span className="o-small o-sat">TP/SL</span>
                </div>
              </div>
              <div className="o-row" style={{ gap: 3.258 }}>
                <span className="o-small o-sat" style={{ fontSize: 8.961 }}>
                  Isolated
                </span>
                <img className="o-i13" src={`${ART}/arrows-left-right.svg`} alt="" />
              </div>
            </div>
          </div>
          <div className="o-review">
            <div className="o-primary o-orb" style={{ width: 286.747 }}>
              <span>Review</span>
            </div>
          </div>
        </div>
      </div>
      <div className="o-ls o-orb">
        <i
          className="o-blob"
          style={{ left: "calc(50% - 1.19px)", top: "calc(50% + .26px)", translate: "-50% -50%", opacity: 0.4 }}
        />
        <div className="o-b o-long">
          <span>Long</span>
          <i className="o-blob" style={{ left: "calc(50% - .18px)", top: 30.92, translate: "-50% 0" }} />
        </div>
        <div className="o-b o-short">
          <span>Short</span>
        </div>
      </div>
    </div>
  );
}

const SLICES = Array.from({ length: 19 }, (_, i) => i - 9);

function CoinFace({ side }: { side: "front" | "backf" }) {
  return (
    <div className={`o-face o-${side}`}>
      <img className="o-teeth" src={`${ART}/coin-teeth.svg`} alt="" />
      <img className="o-rim" src={`${ART}/coin-rim.svg`} alt="" />
      <img className="o-groove" src={`${ART}/coin-groove.svg`} alt="" />
      <img className="o-cface" src={`${ART}/coin-face.png`} alt="" />
      <div className="o-bezel">
        <img src={`${ART}/coin-bezel.svg`} alt="" />
      </div>
      <div className="o-slot">
        {side === "front" ? (
          <img className="o-usdw" src={`${ART}/usdw-logo.svg`} alt="" />
        ) : (
          <p className="o-ticker">$USDW</p>
        )}
      </div>
    </div>
  );
}

/** The coin's edge is thin slices stacked in depth, as in Figma. */
export function Coin() {
  return (
    <div className="o-coin-box o-rise" aria-hidden>
      <div className="o-pivot">
        <div className="o-coin">
          <CoinFace side="backf" />
          <div className="o-edge">
            {SLICES.map((i) => (
              <img
                key={i}
                src={`${ART}/coin-slice.svg`}
                alt=""
                style={{ transform: `translateZ(${(i * 0.4366).toFixed(3)}px)` }}
              />
            ))}
          </div>
          <CoinFace side="front" />
        </div>
      </div>
    </div>
  );
}
