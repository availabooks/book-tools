// availaTutor — narrated, hands-on lessons that run inside a tool on the page.
//
// A lesson (written in a chapter as a `::: {.tutor}` div, see
// author-tools/html.js's injectTutorLessons) is a list of steps. Each step has
// a `say` line (narrated by an MP3 made at build time) and optionally one
// action for the tool to perform: type, point, run, ... A fake cursor moves
// to where the action happens, really clicks real buttons, and the tool is
// driven through an ADAPTER that the tool's own module registers:
//
//   window.availaTutor.registerAdapter("monaco", {
//     match(el)  → true when el is a tool this adapter can drive,
//     attach(el) → Promise of an instance:
//       {
//         root,                          // the visible element (bar goes after it)
//         actions: { type(args, ctx), run(args, ctx), ... },
//         nominalMs(action, args),       // optional: how long an action takes
//         snapshot(), restore(state),    // the tool's state, for rewind and undo
//         setLocked(bool),               // read-only while the tutor drives
//         onUserChange(cb),              // call cb when the STUDENT changes things
//       }
//   })
//
// Every tutored tool gets its own Tutor (engine + movie bar + cursor + audio),
// so several tools on one page keep separate state. A small coordinator makes
// sure only one of them plays at a time.
//
// The timeline always has a length: a step lasts as long as its clip, or an
// estimate when it has no clip. Playback is clocked by timers, not by the
// audio element, so a lesson with no audio at all plays the same way (just
// silently) and the scrubber works.
//
// Rewind uses a snapshot of the tool's state taken before every step.
(function () {
  "use strict"

  var CANCELLED = { cancelled: true }
  var MIN_SCALE = 0.45
  var MAX_SCALE = 2.5
  var SLICE_MS = 50 // timeline milliseconds slept per tick (keeps pause responsive)
  var SPEEDS = [0.5, 1, 1.25, 1.5, 2]

  // ---------------------------------------------------------------------------
  // Pure timeline helpers
  // ---------------------------------------------------------------------------

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n))
  }

  /** A step whose narration clip is known to exist and has a measured length. */
  function hasClip(step) {
    return Boolean(step.clip) && step.ms > 0
  }

  /** How long a spoken line takes when there is no clip to measure. */
  function estimateSayMs(say) {
    return Math.max(1500, 65 * String(say || "").length)
  }

  /** How long a step's action takes at normal speed. */
  function nominalActionMs(step, adapter) {
    if (!step.action) return 0
    if (step.action === "wait") return Math.max(0, Number(step.args) || 0)
    if (adapter && typeof adapter.nominalMs === "function") {
      var n = adapter.nominalMs(step.action, step.args)
      if (n > 0) return n
    }
    return 800
  }

  /** A step's length on the timeline, in milliseconds. */
  function stepDuration(step, adapter) {
    if (hasClip(step)) return step.ms
    return Math.max(estimateSayMs(step.say), nominalActionMs(step, adapter) + 400)
  }

  /** The step a time falls in, and how far into it. Past the end is the last step's end. */
  function locateTime(durations, t) {
    var acc = 0
    var last = durations.length - 1
    for (var i = 0; i <= last; i += 1) {
      if (t < acc + durations[i] || i === last) {
        return { index: i, offset: clamp(t - acc, 0, durations[i]) }
      }
      acc += durations[i]
    }
    return { index: 0, offset: 0 }
  }

  /** The time a step starts at. */
  function startOf(durations, index) {
    var acc = 0
    for (var i = 0; i < index; i += 1) acc += durations[i]
    return acc
  }

  /** "m:ss" for a millisecond count. */
  function formatTime(ms) {
    var total = Math.max(0, Math.round(ms / 1000))
    var s = total % 60
    return Math.floor(total / 60) + ":" + (s < 10 ? "0" : "") + s
  }

  // Narration clips live only on the app. Preview (local.availabooks.com)
  // does not proxy /audio, so every page loads them from production.
  var CLIP_ORIGIN = "https://app.availabooks.com"

  /**
   * Resolves a lesson clip path to the app that stores narration.
   * @param {string} src - Root-relative clip path, or an already-absolute URL.
   */
  function clipUrl(src) {
    if (!src || src.charAt(0) !== "/") return src
    return CLIP_ORIGIN + src
  }

  // How far ahead of the voice the highlight reads, so the word is lit as it arrives.
  var TRANSCRIPT_LEAD_MS = 250

  /**
   * How many letters and digits a word has. Punctuation does not make it longer.
   * @param {string} word
   */
  function wordWeight(word) {
    var n = 0
    for (var i = 0; i < word.length; i += 1) {
      var c = word.charCodeAt(i)
      var letter = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
      if (letter) n += 1
    }
    return n || 1
  }

  /**
   * Which word the caption should highlight.
   * Longer words take longer. The clock is read a little early so the highlight leads the voice.
   * @param {string} text - The whole spoken line.
   * @param {number} elapsed - Milliseconds already heard.
   * @param {number} duration - How long the line lasts, in milliseconds.
   * @param {number} [leadMs] - How far ahead to read. Defaults to a quarter of a second.
   */
  function spokenWordIndex(text, elapsed, duration, leadMs) {
    var weights = []
    var total = 0
    var match
    var re = /\S+/g
    while ((match = re.exec(text || ""))) {
      var weight = wordWeight(match[0])
      weights.push(weight)
      total += weight
    }
    if (!weights.length) return -1
    var lead = leadMs === undefined ? TRANSCRIPT_LEAD_MS : leadMs
    var span = duration > 0 ? duration : 0
    var t = clamp((Number(elapsed) || 0) + lead, 0, span)
    if (!span) return 0
    if (t >= span) return weights.length - 1
    var target = (t / span) * total
    var acc = 0
    for (var i = 0; i < weights.length; i += 1) {
      acc += weights[i]
      if (target < acc) return i
    }
    return weights.length - 1
  }

  // ---------------------------------------------------------------------------
  // Coordinator: only one tutor plays at a time
  // ---------------------------------------------------------------------------

  function makeCoordinator(dispatch) {
    return {
      active: null,
      /** `tutor` is about to play: pause whichever other tutor is playing. */
      request: function (tutor) {
        var previous = this.active
        if (previous && previous !== tutor) previous.pause()
        this.active = tutor
        if (dispatch) dispatch("availatutor:play")
      },
      release: function (tutor) {
        if (this.active === tutor) this.active = null
      },
    }
  }

  // ---------------------------------------------------------------------------
  // The engine: runs one lesson against one adapter. No DOM in here.
  // ---------------------------------------------------------------------------

  /**
   * @param {{
   *   steps: object[], adapter: object,
   *   env: { wait(ms): Promise, audio: object, cursor?: object, reveal?: Function },
   *   coordinator?: object, onChange?: Function, rate?: number, muted?: boolean,
   * }} options
   */
  function TutorEngine(options) {
    this.steps = options.steps
    this.adapter = options.adapter
    this.env = options.env
    this.coordinator = options.coordinator || null
    this.onChange = options.onChange || function () {}
    this.rate = options.rate || 1
    this.muted = Boolean(options.muted)
    this.volume = options.volume === undefined ? 1 : clamp(Number(options.volume) || 0, 0, 1)

    var adapter = this.adapter
    this.durations = this.steps.map(function (step) { return stepDuration(step, adapter) })
    this.total = this.durations.reduce(function (a, b) { return a + b }, 0)

    this.index = 0
    this.stepElapsed = 0
    this.playing = false
    this.ended = false
    this.started = false
    this.dirty = false // the student has changed the tool since the tutor last set it

    this.snapshots = []
    this.finalState = undefined
    this._token = 0
    this._waiters = []
    this._clipActive = false
    this._running = false
    this._warned = {}

    var self = this
    if (typeof this.adapter.onUserChange === "function") {
      this.adapter.onUserChange(function () {
        self.dirty = true
        self._notify()
      })
    }
  }

  TutorEngine.prototype = {
    /** Captures the tool's starting state. Call once, before the first play. */
    init: async function () {
      this.snapshots[0] = await this.adapter.snapshot()
    },

    /** Where the playhead is, in timeline milliseconds. */
    get position() {
      if (this.ended) return this.total
      return startOf(this.durations, this.index) + Math.min(this.stepElapsed, this.durations[this.index] || 0)
    },

    play: function () {
      if (this.ended) {
        this.restart()
        return
      }
      if (this.coordinator) this.coordinator.request(this)
      this.started = true
      this.playing = true
      if (this.adapter.setLocked) this.adapter.setLocked(true)
      if (this.env.reveal) this.env.reveal()
      if (this.env.cursor) this.env.cursor.resume()
      if (this._clipActive) this.env.audio.resume()
      this._wake()
      if (!this._running) this._start(this.index, this.index, undefined)
      this._notify()
    },

    /** Stops the tutor and hands the tool to the student. */
    pause: function () {
      this.playing = false
      if (this._clipActive) this.env.audio.pause()
      if (this.env.cursor) this.env.cursor.freeze()
      if (this.adapter.setLocked) this.adapter.setLocked(false)
      if (this.coordinator) this.coordinator.release(this)
      this._notify()
    },

    /** Jumps to a step's start, restoring the tool to how the lesson had it there. */
    seekToStep: function (i, opts) {
      opts = opts || {}
      var target = clamp(i, 0, this.steps.length - 1)
      var from = target
      var state = this.snapshots[target]
      if (state === undefined) {
        // Not reached yet: restore the nearest earlier snapshot and fast-forward.
        for (var k = target - 1; k >= 0; k -= 1) {
          if (this.snapshots[k] !== undefined) {
            from = k
            state = this.snapshots[k]
            break
          }
        }
      }
      var wantPlay = opts.play === undefined ? this.playing : opts.play
      this.started = true
      this.ended = false
      this.index = target
      this.stepElapsed = 0
      this._start(from, target, state)
      if (wantPlay) this.play()
      else if (this.playing) this.pause()
      this._notify()
    },

    seekToTime: function (ms) {
      this.seekToStep(locateTime(this.durations, ms).index)
    },

    nextStep: function () {
      this.seekToStep(this.index + 1)
    },

    /** Back to the start of this step, or the one before when already near its start. */
    prevStep: function () {
      this.seekToStep(this.stepElapsed > 1500 ? this.index : this.index - 1)
    },

    restart: function () {
      this.seekToStep(0, { play: true })
    },

    /**
     * Puts the tool back the way the lesson left it at the current step, so the
     * tutor can carry on cleanly. Stays paused (or ended) until play is pressed.
     */
    undo: async function () {
      this.dirty = false
      if (this.ended) {
        this._cancel()
        if (this.finalState !== undefined) await this.adapter.restore(this.finalState)
        this._notify()
        return
      }
      var wasPlaying = this.playing
      this._start(this.index, this.index, this.snapshots[this.index])
      this.stepElapsed = 0
      if (wasPlaying) this.pause()
      this._notify()
    },

    setRate: function (rate) {
      this.rate = rate
      this.env.audio.setRate(rate)
      this._notify()
    },

    setMuted: function (muted) {
      this.muted = muted
      this.env.audio.setMuted(muted)
      this._notify()
    },

    setVolume: function (volume) {
      this.volume = clamp(Number(volume) || 0, 0, 1)
      this.env.audio.setVolume(this.volume)
      if (this.volume > 0 && this.muted) {
        this.muted = false
        this.env.audio.setMuted(false)
      }
      this._notify()
    },

    // -- internals --------------------------------------------------------

    _notify: function () {
      this.onChange(this)
    },

    _check: function (token) {
      if (token !== this._token) throw CANCELLED
    },

    _wake: function () {
      var waiters = this._waiters
      this._waiters = []
      for (var i = 0; i < waiters.length; i += 1) waiters[i]()
    },

    _cancel: function () {
      this._token += 1
      if (this._clipActive) {
        this.env.audio.stop()
        this._clipActive = false
      }
      this._wake()
    },

    _gate: async function (token) {
      while (!this.playing) {
        var self = this
        await new Promise(function (resolve) { self._waiters.push(resolve) })
        this._check(token)
      }
    },

    /** Sleeps `tms` timeline milliseconds (real time is tms / rate), pausing when paused. */
    _sleep: async function (token, tms, turbo) {
      var left = Math.max(0, tms)
      if (turbo) {
        this.stepElapsed += left
        await this.env.wait(0)
        this._check(token)
        return
      }
      while (left > 0) {
        this._check(token)
        if (!this.playing) {
          await this._gate(token)
          continue
        }
        var slice = Math.min(left, SLICE_MS)
        await this.env.wait(slice / this.rate)
        this._check(token)
        if (!this.playing) continue // paused mid-slice: don't count it
        left -= slice
        this.stepElapsed += slice
        this._notify()
      }
    },

    _start: function (from, turboUntil, restoreState) {
      this._cancel()
      var token = this._token
      this._running = true
      this._run(token, from, turboUntil, restoreState).catch(function (error) {
        if (error !== CANCELLED) console.error("availaTutor:", error)
      })
    },

    _run: async function (token, from, turboUntil, restoreState) {
      try {
        if (restoreState !== undefined) {
          await this.adapter.restore(restoreState)
          this._check(token)
          this.dirty = false
        }
        for (var i = from; i < this.steps.length; i += 1) {
          this._check(token)
          this.index = i
          this.stepElapsed = 0
          // Step 0's snapshot is the pristine starting state taken by init().
          if (!(i === 0 && this.snapshots[0] !== undefined)) {
            this.snapshots[i] = await this.adapter.snapshot()
            this._check(token)
          }
          await this._playStep(token, i, i < turboUntil)
        }
        this._check(token)
        await this._finish(token)
      } catch (error) {
        if (error !== CANCELLED) throw error
      } finally {
        if (token === this._token) this._running = false
      }
    },

    _finish: async function (token) {
      this.finalState = await this.adapter.snapshot()
      this._check(token)
      this.ended = true
      this.playing = false
      this.stepElapsed = this.durations[this.durations.length - 1] || 0
      if (this.adapter.setLocked) this.adapter.setLocked(false)
      if (this.env.cursor) this.env.cursor.hide()
      if (this.coordinator) this.coordinator.release(this)
      this._notify()
    },

    _playStep: async function (token, i, turbo) {
      var step = this.steps[i]
      var duration = this.durations[i]
      if (!turbo) await this._gate(token)
      this._check(token)

      if (!turbo && hasClip(step)) {
        this._clipActive = true
        this.env.audio.play(step.clip.src, { rate: this.rate, muted: this.muted, volume: this.volume })
      }
      // Stretch or squeeze the action so it fits the narration.
      var nominal = nominalActionMs(step, this.adapter) + 300
      var scale = turbo ? 1 : clamp(duration / nominal, MIN_SCALE, MAX_SCALE)
      var ctx = this._makeCtx(token, turbo, scale)
      this._notify()

      if (step.action === "wait") {
        await this._sleep(token, Number(step.args) || 0, turbo)
      } else if (step.action) {
        var fn = this.adapter.actions && this.adapter.actions[step.action]
        if (typeof fn !== "function") {
          if (!this._warned[step.action]) {
            this._warned[step.action] = true
            console.warn('availaTutor: this tool has no "' + step.action + '" action; step ' + (i + 1) + " is narration only.")
          }
        } else {
          try {
            await fn.call(this.adapter.actions, step.args, ctx)
          } catch (error) {
            if (error === CANCELLED) throw error
            console.warn("availaTutor: step " + (i + 1) + ' "' + step.action + '" failed:', error)
          }
        }
      }

      var remaining = duration - this.stepElapsed
      if (remaining > 0) await this._sleep(token, remaining, turbo)
      if (this._clipActive) {
        this.env.audio.stop()
        this._clipActive = false
      }
    },

    /** What an adapter's action gets to move the cursor, click and wait with. */
    _makeCtx: function (token, turbo, scale) {
      var self = this
      var cursor = this.env.cursor
      var ctx = {
        turbo: turbo,
        scale: scale,
        /** Sleeps `ms` of action time (stretched to fit the narration). */
        sleep: function (ms) { return self._sleep(token, ms * scale, turbo) },
        check: function () { self._check(token) },
        /** Glides the cursor to a viewport point {x, y}. */
        moveTo: async function (point) {
          if (!cursor) return
          var ms = turbo ? 0 : clamp(260 + cursor.distanceTo(point) * 1.05, 320, 1100) * scale
          cursor.moveTo(point, turbo ? 0 : ms / self.rate)
          await self._sleep(token, ms, turbo)
        },
        press: async function () {
          if (cursor && !turbo) cursor.press()
          await ctx.sleep(turbo ? 0 : 110)
        },
        /** Moves to an element, presses, and fires the real events a click does. */
        click: async function (el) {
          var rect = el.getBoundingClientRect()
          var x = rect.left + rect.width / 2
          var y = rect.top + rect.height / 2
          await ctx.moveTo({ x: x, y: y })
          await ctx.press()
          ctx.check()
          if (typeof PointerEvent === "function") {
            var init = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType: "mouse", isPrimary: true }
            el.dispatchEvent(new PointerEvent("pointerdown", init))
            el.dispatchEvent(new MouseEvent("mousedown", init))
            el.dispatchEvent(new PointerEvent("pointerup", init))
            el.dispatchEvent(new MouseEvent("mouseup", init))
          }
          el.click()
          await ctx.sleep(turbo ? 0 : 180)
        },
      }
      return ctx
    },
  }

  var core = {
    TutorEngine: TutorEngine,
    makeCoordinator: makeCoordinator,
    locateTime: locateTime,
    startOf: startOf,
    stepDuration: stepDuration,
    estimateSayMs: estimateSayMs,
    formatTime: formatTime,
    clipUrl: clipUrl,
    spokenWordIndex: spokenWordIndex,
    TRANSCRIPT_LEAD_MS: TRANSCRIPT_LEAD_MS,
    CANCELLED: CANCELLED,
    MIN_SCALE: MIN_SCALE,
    MAX_SCALE: MAX_SCALE,
  }
  if (typeof module !== "undefined" && module.exports) module.exports = core
  if (typeof document === "undefined") return

  // ===========================================================================
  // Browser side: cursor, audio, movie bar, mounting
  // ===========================================================================

  var STYLE_ID = "availatutor-styles"
  var PREFS_KEY = "availatutor-prefs"

  var CSS = [
    ".availatutor-lesson{display:none}",
    ".availatutor-cursor{position:absolute;left:0;top:0;z-index:100000;pointer-events:none;display:none;",
    "  transition:transform 600ms cubic-bezier(0.45,0.05,0.25,1);will-change:transform}",
    ".availatutor-cursor svg{display:block;margin:-3px 0 0 -5px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45));transition:transform 110ms}",
    ".availatutor-cursor i{position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;",
    "  border:2px solid rgba(79,156,249,.9);opacity:0;transform:scale(.4);transition:opacity 110ms,transform 110ms}",
    ".availatutor-cursor.is-down svg{transform:scale(.84)}",
    ".availatutor-cursor.is-down i{opacity:1;transform:scale(1)}",
    ".availatutor-frame{margin:1.5rem 0;border-radius:var(--radius-md,0.8rem);overflow:hidden;",
    "  box-shadow:var(--shadow-lg,0 24px 60px rgba(15,23,42,.18));outline:1px solid rgba(148,163,184,.22)}",
    ".availatutor-frame>.monaco{margin:0;border:0;border-radius:0;box-shadow:none}",
    ".availatutor-bar{box-sizing:border-box;margin:0;padding:8px 10px;background:#111827;color:#d4d4d4;",
    "  border-top:1px solid rgba(255,255,255,.08);font:13px/1.4 system-ui,sans-serif}",
    ".availatutor-bar *{box-sizing:border-box}",
    ".availatutor-bar .at-caption{height:1.4em;margin:6px 0 0;overflow:hidden;font-size:14px;line-height:1.4}",
    ".availatutor-bar .at-track{display:block;position:relative}",
    ".availatutor-bar .at-w.is-spoken{background:rgba(79,156,249,.55);color:#fff;border-radius:2px}",
    ".availatutor-bar .at-caption:not(.is-transcript) .at-track{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".availatutor-bar .at-volume{width:4.5rem;min-width:4.5rem;accent-color:#4f9cf9;cursor:pointer}",
    ".availatutor-bar .at-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
    ".availatutor-bar button,.availatutor-bar select{font:inherit;color:inherit;background:#3c3c3c;",
    "  border:1px solid rgba(255,255,255,.14);border-radius:4px;padding:3px 9px;min-height:30px;cursor:pointer}",
    ".availatutor-bar button:hover:not(:disabled){background:#4a4a4a}",
    ".availatutor-bar button:disabled{opacity:.45;cursor:default}",
    ".availatutor-bar button:focus-visible,.availatutor-bar select:focus-visible,.availatutor-bar input:focus-visible{outline:2px solid #4f9cf9;outline-offset:2px}",
    ".availatutor-bar .at-play{min-width:42px;background:#4f9cf9;color:#0b1220;border-color:#4f9cf9;font-weight:600}",
    ".availatutor-bar .at-play:hover:not(:disabled){background:#6aaefb}",
    ".availatutor-bar .at-scrub{flex:1 1 140px;min-width:100px;accent-color:#4f9cf9}",
    ".availatutor-bar .at-time{font-variant-numeric:tabular-nums;white-space:nowrap}",
    ".availatutor-bar .at-prompt{margin-top:8px;padding:8px;border-radius:4px;background:#1e1e1e}",
    ".availatutor-bar .at-prompt p{margin:0 0 6px}",
    ".availatutor-bar .at-badge{font-size:11px;padding:1px 6px;border-radius:9px;background:#5a4a1a;color:#ffe08a}",
    "@media (max-width:520px){.availatutor-bar .at-scrub{order:9;flex-basis:100%}}",
  ].join("\n")

  function el(tag, attrs) {
    var node = document.createElement(tag)
    var children = Array.prototype.slice.call(arguments, 2)
    for (var key in attrs || {}) {
      if (key === "class") node.className = attrs[key]
      else if (key.slice(0, 2) === "on") node.addEventListener(key.slice(2), attrs[key])
      else node.setAttribute(key, attrs[key])
    }
    children.forEach(function (child) {
      if (child != null) node.appendChild(typeof child === "string" ? document.createTextNode(child) : child)
    })
    return node
  }

  function loadPrefs() {
    try {
      var saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")
      var volume = typeof saved.volume === "number" ? clamp(saved.volume, 0, 1) : 1
      return { rate: SPEEDS.indexOf(saved.rate) >= 0 ? saved.rate : 1, muted: Boolean(saved.muted), volume: volume }
    } catch (error) {
      return { rate: 1, muted: false, volume: 1 }
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch (error) { /* private window or blocked storage: the setting just won't stick */ }
  }

  /** The tutor's fake mouse pointer. Positions are in document coordinates. */
  function Cursor(home) {
    this.node = el("div", { class: "availatutor-cursor", "aria-hidden": "true" },
      el("i"))
    this.node.insertAdjacentHTML("afterbegin",
      '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 3l14 8-6 2-3 6z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>')
    document.body.appendChild(this.node)
    this.home = home
    this.at = null
    this.target = null
  }

  Cursor.prototype = {
    _place: function (doc, ms) {
      this.node.style.transitionDuration = ms + "ms"
      this.node.style.transform = "translate(" + doc.x + "px," + doc.y + "px)"
      this.at = doc
      this.target = doc
    },
    _toDoc: function (p) {
      return { x: p.x + window.pageXOffset, y: p.y + window.pageYOffset }
    },
    show: function () {
      this.node.style.display = "block"
    },
    hide: function () {
      this.node.style.display = "none"
    },
    distanceTo: function (point) {
      if (!this.at) return 600
      var doc = this._toDoc(point)
      return Math.hypot(doc.x - this.at.x, doc.y - this.at.y)
    },
    /** Glides to a viewport point, scrolling the page first if it is off screen. */
    moveTo: function (point, ms) {
      this.show()
      var y = point.y
      if (y < 80 || y > window.innerHeight - 80) {
        var before = window.pageYOffset
        window.scrollBy({ top: y - window.innerHeight / 2, behavior: "instant" })
        y -= window.pageYOffset - before
      }
      var doc = this._toDoc({ x: point.x, y: y })
      if (!this.at) {
        var start = this._toDoc(this.home())
        this._place(start, 0)
        void this.node.offsetWidth // commit the start position before animating
      }
      this._place(doc, ms)
    },
    press: function () {
      var node = this.node
      node.classList.add("is-down")
      setTimeout(function () { node.classList.remove("is-down") }, 110)
    },
    /** Stops mid-flight and disappears: the student has the tool now. */
    freeze: function () {
      if (this.at) {
        var matrix = getComputedStyle(this.node).transform
        this.node.style.transitionDuration = "0ms"
        if (matrix && matrix !== "none") this.node.style.transform = matrix
      }
      this.node.classList.remove("is-down")
      this.hide()
    },
    /** Reappears, finishing the move that was interrupted. */
    resume: function () {
      this.show()
      // First time: appear where the reader pressed play. Otherwise finish the
      // move that was interrupted.
      if (!this.target) this._place(this._toDoc(this.home()), 0)
      else this._place(this.target, 220)
    },
  }

  function makeAudio() {
    var audio = new Audio()
    audio.preload = "auto"
    var swallow = function () {}
    return {
      play: function (src, opts) {
        audio.src = clipUrl(src)
        audio.playbackRate = opts.rate
        audio.volume = opts.volume === undefined ? 1 : opts.volume
        audio.muted = opts.muted
        var started = audio.play()
        if (started && started.catch) started.catch(swallow)
      },
      pause: function () { audio.pause() },
      resume: function () {
        if (!audio.ended && audio.src) {
          var started = audio.play()
          if (started && started.catch) started.catch(swallow)
        }
      },
      stop: function () {
        audio.pause()
        try { audio.currentTime = 0 } catch (error) { /* nothing loaded yet */ }
      },
      setRate: function (rate) { audio.playbackRate = rate },
      setMuted: function (muted) { audio.muted = muted },
      setVolume: function (volume) { audio.volume = volume },
      /** Milliseconds into the clip, or null when nothing is loaded. */
      position: function () {
        if (!audio.src) return null
        var ms = audio.currentTime * 1000
        return isFinite(ms) ? ms : null
      },
    }
  }

  var wait = (function () {
    var calls = 0
    return function (ms) {
      if (ms > 0) return new Promise(function (resolve) { setTimeout(resolve, ms) })
      // Fast-forwarding: mostly microtasks, but hand the browser a turn now and then.
      calls += 1
      if (calls % 25 === 0) return new Promise(function (resolve) { setTimeout(resolve, 0) })
      return Promise.resolve()
    }
  })()

  var coordinator = makeCoordinator(function (name) {
    document.dispatchEvent(new CustomEvent(name))
  })
  // Chapter narration asks the tutor to stop talking when it starts.
  document.addEventListener("availatutor:pause-request", function () {
    if (coordinator.active) coordinator.active.pause()
  })

  // -- movie bar -------------------------------------------------------------

  function buildBar(engine, lesson, api) {
    var steps = engine.steps
    var playBtn = el("button", { type: "button", class: "at-play" })
    var prevBtn = el("button", { type: "button", "aria-label": "Previous step", title: "Previous step" }, "⏮")
    var nextBtn = el("button", { type: "button", "aria-label": "Next step", title: "Next step" }, "⏭")
    var restartBtn = el("button", { type: "button", "aria-label": "Start over", title: "Start over" }, "↻")
    var scrub = el("input", {
      type: "range", class: "at-scrub", min: "0", max: String(Math.round(engine.total)), step: "1", value: "0",
      "aria-label": "Lesson timeline",
    })
    var time = el("span", { class: "at-time" })
    var muteBtn = el("button", { type: "button", "aria-label": "Mute narration", title: "Mute narration" })
    var volume = el("input", {
      type: "range", class: "at-volume", min: "0", max: "1", step: "0.05", value: String(engine.volume),
      "aria-label": "Narration volume", title: "Narration volume",
    })
    var speed = el("select", { "aria-label": "Playback speed", title: "Playback speed" })
    SPEEDS.forEach(function (s) { speed.appendChild(el("option", { value: String(s) }, s + "×")) })
    speed.value = String(engine.rate)
    var undoBtn = el("button", { type: "button", title: "Put the code back the way the lesson has it at this point" }, "Undo my work")
    var track = el("span", { class: "at-track" })
    var caption = el("p", { class: "at-caption", "aria-live": "polite" }, track)
    var promptBox = el("div", { class: "at-prompt", hidden: "" })
    var silent = steps.some(function (s) { return !hasClip(s) })
    var badge = silent
      ? el("span", { class: "at-badge", title: "Some steps have no narration yet. Build the book signed in, with edge-tts installed, to generate it." },
          "no narration")
      : null

    var bar = el("div", { class: "availatutor-bar", role: "group", "aria-label": "Tutor lesson controls" },
      el("div", { class: "at-row" }, restartBtn, prevBtn, playBtn, nextBtn, scrub, time, muteBtn, volume, speed, undoBtn, badge),
      caption,
      promptBox)

    var scrubbing = false
    var message = ""

    function showPrompt(text, buttons) {
      promptBox.textContent = ""
      promptBox.appendChild(el("p", {}, text))
      var row = el("div", { class: "at-row" })
      buttons.forEach(function (b) {
        row.appendChild(el("button", { type: "button", onclick: function () { hidePrompt(); b.run() } }, b.label))
      })
      promptBox.appendChild(row)
      promptBox.hidden = false
      var first = row.querySelector("button")
      if (first) first.focus()
    }
    function hidePrompt() {
      promptBox.hidden = true
      promptBox.textContent = ""
    }

    function pressPlay() {
      if (engine.playing) {
        engine.pause()
        message = "Paused. The code is yours. Press play to continue."
        return
      }
      message = ""
      if (engine.ended) {
        if (engine.dirty) {
          showPrompt("Starting over puts the lesson's starting code back and replaces your changes.", [
            { label: "Start over", run: function () { engine.restart() } },
            { label: "Cancel", run: function () {} },
          ])
        } else {
          engine.restart()
        }
        return
      }
      if (engine.dirty) {
        showPrompt("You've changed the code since the lesson last set it.", [
          { label: "Undo my changes & continue", run: function () { engine.undo().then(function () { engine.play() }) } },
          { label: "Keep my changes & continue", run: function () { engine.play() } },
        ])
        return
      }
      engine.play()
    }

    function persist() {
      savePrefs({ rate: engine.rate, muted: engine.muted, volume: engine.volume })
    }

    playBtn.addEventListener("click", pressPlay)
    restartBtn.addEventListener("click", function () { hidePrompt(); message = ""; engine.restart() })
    prevBtn.addEventListener("click", function () { hidePrompt(); engine.prevStep() })
    nextBtn.addEventListener("click", function () { hidePrompt(); engine.nextStep() })
    undoBtn.addEventListener("click", function () {
      hidePrompt()
      engine.undo().then(function () {
        message = engine.ended ? "Your changes are undone." : "Undone. Press play and the lesson picks up from this step."
        render()
      })
    })
    muteBtn.addEventListener("click", function () {
      engine.setMuted(!engine.muted)
      persist()
    })
    volume.addEventListener("input", function () {
      engine.setVolume(Number(volume.value))
      persist()
    })
    speed.addEventListener("change", function () {
      engine.setRate(Number(speed.value))
      persist()
    })
    scrub.addEventListener("input", function () {
      scrubbing = true
      time.textContent = formatTime(Number(scrub.value)) + " / " + formatTime(engine.total)
    })
    scrub.addEventListener("change", function () {
      scrubbing = false
      hidePrompt()
      engine.seekToTime(Number(scrub.value))
    })

    function render() {
      var step = steps[engine.index]
      playBtn.textContent = engine.playing ? "⏸" : engine.ended ? "↻" : "▶"
      var playLabel = engine.playing ? "Pause and try it yourself" : engine.ended ? "Play again" : "Play"
      playBtn.setAttribute("aria-label", playLabel)
      playBtn.title = playLabel
      if (!scrubbing) {
        scrub.value = String(Math.round(engine.position))
        time.textContent = formatTime(engine.position) + " / " + formatTime(engine.total)
      }
      scrub.setAttribute("aria-valuetext", time.textContent)
      var quiet = engine.muted || engine.volume === 0
      muteBtn.textContent = quiet ? "🔇" : engine.volume < 0.5 ? "🔉" : "🔊"
      muteBtn.setAttribute("aria-label", engine.muted ? "Unmute narration" : "Mute narration")
      if (document.activeElement !== volume) volume.value = String(engine.volume)
      undoBtn.disabled = !engine.dirty
      var transcript = engine.playing ? (step && step.say) || "" : ""
      var text = transcript || statusText()
      caption.classList.toggle("is-transcript", Boolean(transcript))
      if (text !== shown) {
        shown = text
        activeWord = -1
        if (transcript) fillTranscript(text)
        else track.textContent = text
        if (text) caption.setAttribute("title", text)
        else caption.removeAttribute("title")
      }
      if (transcript) placeTranscript()
      else track.style.transform = ""
    }

    var shown = ""
    var activeWord = -1

    /** The one line under the controls when narration is not playing. */
    function statusText() {
      if (message) return message
      if (engine.ended) return "Lesson finished. The tool is yours to try."
      if (!engine.started) return "Press play. Pause any time to try it yourself."
      return ""
    }

    /**
     * Lays the spoken line out as one span per word so the current word can be marked.
     * @param {string} text
     */
    function fillTranscript(text) {
      track.textContent = ""
      var re = /\S+/g
      var last = 0
      var match
      while ((match = re.exec(text))) {
        if (match.index > last) track.appendChild(document.createTextNode(text.slice(last, match.index)))
        track.appendChild(el("span", { class: "at-w" }, match[0]))
        last = match.index + match[0].length
      }
      if (last < text.length) track.appendChild(document.createTextNode(text.slice(last)))
    }

    /** Where the voice is. Follows the clip once it is ahead of the lesson clock. */
    function heardMs() {
      var heard = engine.stepElapsed
      var media = typeof engine.env.audio.position === "function" ? engine.env.audio.position() : null
      if (typeof media === "number" && media > heard) heard = media
      return heard
    }

    /** Highlights the current word and keeps its line in the one-line caption. */
    function placeTranscript() {
      var nodes = track.querySelectorAll(".at-w")
      var index = spokenWordIndex(shown, heardMs(), engine.durations[engine.index] || 0)
      if (index !== activeWord) {
        if (nodes[activeWord]) nodes[activeWord].classList.remove("is-spoken")
        activeWord = index
        if (nodes[activeWord]) nodes[activeWord].classList.add("is-spoken")
      }
      var node = nodes[activeWord]
      if (!node) return
      var lineHeight = caption.clientHeight
      if (!lineHeight) return
      var line = Math.round(node.offsetTop / lineHeight)
      track.style.transform = line ? "translateY(-" + (line * lineHeight) + "px)" : ""
    }

    var pending = false
    engine.onChange = function () {
      if (pending) return
      pending = true
      requestAnimationFrame(function () {
        pending = false
        render()
      })
    }
    render()
    return { bar: bar, playButton: playBtn }
  }

  // -- registry and mounting -------------------------------------------------

  var adapters = []
  var pending = []
  var tutors = []

  /**
   * Puts the movie bar under the tool and frames them as one player.
   * @param {HTMLElement} root - The tool the lesson drives.
   * @param {HTMLElement} bar - The movie bar.
   */
  function surroundTool(root, bar) {
    var parent = root.parentNode
    if (!parent) {
      root.insertAdjacentElement("afterend", bar)
      return
    }
    var frame = el("div", { class: "availatutor-frame" })
    parent.insertBefore(frame, root)
    frame.appendChild(root)
    frame.appendChild(bar)
  }

  function resolveTarget(lessonEl, lesson) {
    if (lesson.target) return document.querySelector(lesson.target)
    return lessonEl.previousElementSibling
  }

  function tryMount(lessonEl) {
    if (lessonEl.hasAttribute("data-availatutor-mounted")) return
    var lesson
    try {
      lesson = JSON.parse(lessonEl.getAttribute("data-lesson"))
    } catch (error) {
      console.warn("availaTutor: a lesson on this page could not be read.", error)
      lessonEl.setAttribute("data-availatutor-mounted", "error")
      return
    }
    var target = resolveTarget(lessonEl, lesson)
    if (!target) return
    var entry = null
    for (var i = 0; i < adapters.length && !entry; i += 1) {
      try {
        if (adapters[i].adapter.match(target)) entry = adapters[i]
      } catch (error) {
        console.warn("availaTutor: adapter " + adapters[i].name + " failed to match.", error)
      }
    }
    if (!entry) return
    lessonEl.setAttribute("data-availatutor-mounted", "1")
    Promise.resolve(entry.adapter.attach(target))
      .then(function (instance) { return mountTutor(lessonEl, lesson, target, instance) })
      .catch(function (error) {
        lessonEl.setAttribute("data-availatutor-mounted", "error")
        console.warn("availaTutor: the " + entry.name + " adapter could not attach to its tool.", error)
      })
  }

  async function mountTutor(lessonEl, lesson, target, instance) {
    var root = instance.root || target
    var prefs = loadPrefs()
    var homeButton = null
    var cursor = new Cursor(function () {
      var rect = (homeButton || root).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    var env = {
      wait: wait,
      audio: makeAudio(),
      cursor: cursor,
      reveal: function () {
        var rect = root.getBoundingClientRect()
        if (rect.bottom < 0 || rect.top > window.innerHeight) {
          root.scrollIntoView({ block: "center", behavior: "instant" })
        }
      },
    }
    var engine = new TutorEngine({
      steps: lesson.steps, adapter: instance, env: env, coordinator: coordinator,
      rate: prefs.rate, muted: prefs.muted, volume: prefs.volume,
    })
    await engine.init()
    var built = buildBar(engine, lesson)
    homeButton = built.playButton
    surroundTool(root, built.bar)

    // The student touching the tool while the tutor drives it takes over. The
    // tutor's own events are synthetic (isTrusted is false) so they never do.
    function takeOver(event) {
      if (event.isTrusted && engine.playing) engine.pause()
    }
    root.addEventListener("pointerdown", takeOver, true)
    root.addEventListener("keydown", takeOver, true)

    tutors.push(engine)
    api.tutors = tutors
  }

  function mountPending() {
    var still = []
    pending.forEach(function (lessonEl) {
      tryMount(lessonEl)
      if (!lessonEl.hasAttribute("data-availatutor-mounted")) still.push(lessonEl)
    })
    pending = still
  }

  function scan() {
    var found = document.querySelectorAll(".availatutor-lesson:not([data-availatutor-mounted])")
    for (var i = 0; i < found.length; i += 1) {
      if (pending.indexOf(found[i]) < 0) pending.push(found[i])
    }
    mountPending()
  }

  function registerAdapter(name, adapter) {
    adapters.push({ name: name, adapter: adapter })
    mountPending()
  }

  function warnAboutUnclaimed() {
    pending.forEach(function (lessonEl) {
      if (!lessonEl.hasAttribute("data-availatutor-mounted")) {
        console.warn("availaTutor: no adapter claimed the tool this lesson belongs to, so it will not play.", lessonEl.previousElementSibling)
      }
    })
  }

  var api = window.availaTutor = {
    registerAdapter: registerAdapter,
    tutors: tutors,
    coordinator: coordinator,
    TutorEngine: TutorEngine,
  }

  // Adapters that registered before this script loaded queued themselves up.
  var queued = window.availaTutorQueue
  window.availaTutorQueue = { push: function (entry) { registerAdapter(entry[0], entry[1]) } }
  if (Array.isArray(queued)) queued.forEach(function (entry) { adapters.push({ name: entry[0], adapter: entry[1] }) })

  function start() {
    if (!document.getElementById(STYLE_ID)) {
      var style = el("style", { id: STYLE_ID })
      style.textContent = CSS
      document.head.appendChild(style)
    }
    scan()
    window.addEventListener("load", function () { setTimeout(warnAboutUnclaimed, 5000) })
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start)
  else start()
})()
