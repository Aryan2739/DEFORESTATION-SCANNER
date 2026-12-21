// GSAP 3.13 + ScrollTrigger + SplitText + Lenis smooth scroll choreography.
// Respects prefers-reduced-motion: reduce (keeps all content immediately visible with zero motion).

function animateMetricNumber(el, targetVal, decimals = 0, suffix = "") {
  if (!el || typeof window.gsap === "undefined" || !Number.isFinite(targetVal)) return;
  const obj = { val: 0 };
  window.gsap.to(obj, {
    val: targetVal,
    duration: 0.9,
    ease: "power2.out",
    onUpdate: () => {
      const formatted = decimals > 0
        ? obj.val.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
        : Math.round(obj.val).toLocaleString("en-US");
      el.textContent = `${formatted}${suffix}`;
    },
    onComplete: () => {
      const finalFormatted = decimals > 0
        ? targetVal.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
        : Math.round(targetVal).toLocaleString("en-US");
      el.textContent = `${finalFormatted}${suffix}`;
    },
  });
}

function initScrollChoreography() {
  const gsap = window.gsap;
  const ScrollTrigger = window.ScrollTrigger;
  const SplitText = window.SplitText;
  const Lenis = window.Lenis;

  const reducedQuery =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (reducedQuery || !gsap || !ScrollTrigger) {
    window.__dsMotion = { reduced: true, lenisActive: false, caseScrubActive: false };
    return;
  }

  gsap.registerPlugin(ScrollTrigger);
  if (SplitText) gsap.registerPlugin(SplitText);

  const mm = gsap.matchMedia();

  mm.add("(prefers-reduced-motion: no-preference)", () => {
    let lenis = null;
    let tickerFn = null;

    if (Lenis) {
      lenis = new Lenis({
        lerp: 0.09,
        smoothWheel: true,
        prevent: (node) =>
          Boolean(node && node.closest && node.closest("#map, .leaflet-container, [data-lenis-prevent], dialog")),
      });
      lenis.on("scroll", ScrollTrigger.update);
      tickerFn = (time) => lenis.raf(time * 1000);
      gsap.ticker.add(tickerFn);
      gsap.ticker.lagSmoothing(0);
    }

    window.__dsMotion = { reduced: false, lenisActive: Boolean(lenis), caseScrubActive: false };

    // Smooth internal anchor scrolling via Lenis when available
    const anchorHandler = (ev) => {
      const link = ev.target.closest('a[href^="#"]');
      if (!link) return;
      const hash = link.getAttribute("href");
      if (!hash || hash === "#") return;
      const target = document.querySelector(hash);
      if (!target) return;
      ev.preventDefault();
      if (lenis) {
        lenis.scrollTo(target, { offset: -64 });
      } else {
        target.scrollIntoView({ behavior: "smooth" });
      }
    };
    document.addEventListener("click", anchorHandler);

    // 1. Hero headline SplitText reveal (accessible line-mask reveal)
    const heroTitle = document.getElementById("hero-title");
    if (heroTitle && SplitText) {
      SplitText.create(heroTitle, {
        type: "lines",
        mask: "lines",
        autoSplit: true,
        onSplit(self) {
          return gsap.from(self.lines, {
            yPercent: 105,
            opacity: 0,
            duration: 0.8,
            stagger: 0.08,
            ease: "power3.out",
          });
        },
      });
    }

    // Hero copy & detection stage subtle entrance
    gsap.from(".hero-copy .eyebrow, .hero-copy .hero-sub, .hero-teaser, .hero-actions, .hero-detect-stage", {
      y: 16,
      opacity: 0,
      duration: 0.65,
      stagger: 0.07,
      ease: "power2.out",
      clearProps: "transform,opacity",
    });

    // 2. Restrained scroll-triggered reveals (opacity + 18px translateY)
    gsap.from(".capability-card", {
      y: 18,
      opacity: 0,
      duration: 0.58,
      stagger: 0.1,
      ease: "power2.out",
      clearProps: "transform,opacity",
      scrollTrigger: {
        trigger: ".capabilities-grid",
        start: "top 84%",
        once: true,
      },
    });

    gsap.from(".case-attribution", {
      y: 18,
      opacity: 0,
      duration: 0.55,
      ease: "power2.out",
      clearProps: "transform,opacity",
      scrollTrigger: {
        trigger: ".case-attribution",
        start: "top 88%",
        once: true,
      },
    });

    gsap.from(".trust-card", {
      y: 18,
      opacity: 0,
      duration: 0.55,
      stagger: 0.08,
      ease: "power2.out",
      clearProps: "transform,opacity",
      scrollTrigger: {
        trigger: ".trust-grid",
        start: "top 86%",
        once: true,
      },
    });

    // 3. Case Study scroll-linked wipe (2016 forest -> 2025 clearing), yields instantly to manual drag/click/keys
    const caseFrame = document.getElementById("case-study-frame");
    const caseHandle = document.getElementById("case-slider-handle");
    let caseScrubTrigger = null;
    if (caseFrame && caseHandle) {
      const scrubState = { split: 82 };
      caseScrubTrigger = ScrollTrigger.create({
        trigger: caseFrame,
        start: "top 75%",
        end: "bottom 40%",
        scrub: 0.6,
        onUpdate(self) {
          if (!caseScrubTrigger) return;
          // Progress 0 -> 82% (2016 forest), Progress 1 -> 18% (2025 clearing)
          scrubState.split = 82 - self.progress * 64;
          caseFrame.style.setProperty("--split", `${scrubState.split.toFixed(2)}%`);
          caseHandle.setAttribute("aria-valuenow", String(Math.round(scrubState.split)));
        },
      });
      window.__dsMotion.caseScrubActive = true;
    }

    const onCaseManual = () => {
      if (caseScrubTrigger) {
        caseScrubTrigger.kill();
        caseScrubTrigger = null;
      }
      if (window.__dsMotion) window.__dsMotion.caseScrubActive = false;
    };
    window.addEventListener("ds:case-manual", onCaseManual);

    // 4. Live results reveal & real number count-up strictly when real results arrive
    const onResultsReady = (ev) => {
      const detail = ev.detail || {};
      gsap.from("#results-section .metric-card, #key-findings-card, #confidence-card", {
        y: 16,
        opacity: 0,
        duration: 0.55,
        stagger: 0.06,
        ease: "power2.out",
        clearProps: "transform,opacity",
      });
      if (typeof detail.baseline === "number") {
        animateMetricNumber(document.getElementById("m-baseline"), detail.baseline, 0);
      }
      if (typeof detail.loss === "number") {
        animateMetricNumber(document.getElementById("m-loss"), detail.loss, 1);
      }
      if (typeof detail.pct === "number") {
        animateMetricNumber(document.getElementById("m-pct"), detail.pct, 2, "%");
      }
      if (typeof detail.hansenMatch === "number") {
        animateMetricNumber(document.getElementById("m-hansen-match"), detail.hansenMatch, 1, "%");
      }
      setTimeout(() => ScrollTrigger.refresh(), 120);
    };
    window.addEventListener("ds:results-ready", onResultsReady);

    return () => {
      document.removeEventListener("click", anchorHandler);
      window.removeEventListener("ds:case-manual", onCaseManual);
      window.removeEventListener("ds:results-ready", onResultsReady);
      if (caseScrubTrigger) caseScrubTrigger.kill();
      if (tickerFn) gsap.ticker.remove(tickerFn);
      if (lenis) lenis.destroy();
    };
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initScrollChoreography);
} else {
  initScrollChoreography();
}
