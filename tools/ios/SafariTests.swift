import Network
import XCTest

/// Plain HTTP over a socket, because the test runner may not be allowed to load http:// addresses.
enum Wire {
    final class Reply: @unchecked Sendable {
        var data = Data(); let done = DispatchSemaphore(value: 0)
        func read(_ c: NWConnection) {
            c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { d, _, end, error in
                if let d { self.data.append(d) }
                if end || error != nil { self.done.signal() } else { self.read(c) }
            }
        }
    }
    static func post(_ path: String, _ body: Data, _ timeout: TimeInterval) -> String {
        let c = NWConnection(host: "127.0.0.1", port: 4173, using: .tcp), reply = Reply()
        c.start(queue: .global())
        c.send(content: Data("POST \(path) HTTP/1.1\r\nHost: localhost\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n".utf8) + body, completion: .contentProcessed { _ in })
        reply.read(c)
        _ = reply.done.wait(timeout: .now() + timeout); c.cancel()
        guard let head = reply.data.range(of: Data("\r\n\r\n".utf8)) else { return "no answer" }
        return String(decoding: reply.data[head.upperBound...], as: UTF8.self)
    }
}

/// Plays the game in Mobile Safari with system touches. The page answers questions through tools/ios/server.mjs.
@MainActor final class SafariTests: XCTestCase {
    lazy var safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    /// Where the page's (0, 0) sits on screen, measured with a real tap.
    var origin = CGVector.zero

    @discardableResult func send(_ path: String, _ body: Data, _ timeout: TimeInterval = 40) -> String { Wire.post(path, body, timeout) }
    @discardableResult func js(_ code: String) -> String { send("/__eval", Data(code.utf8)) }
    func log(_ s: String) { send("/__log", Data("TEST \(s)".utf8)) }
    func shot(_ name: String) { send("/__shot/\(name)", XCUIScreen.main.screenshot().pngRepresentation) }
    func check(_ name: String, _ ok: Bool, _ info: String = "") { log("\(ok ? "ok  " : "FAIL") \(name)\(info.isEmpty ? "" : "  (\(info))")"); XCTAssert(ok, "\(name) \(info)") }
    func wait(_ s: Double) { Thread.sleep(forTimeInterval: s) }
    func until(_ code: String, _ seconds: Double) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if js(code) == "true" { return true }; wait(0.4) }
        return false
    }
    func at(_ x: Double, _ y: Double) -> XCUICoordinate {
        safari.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x + origin.dx, dy: y + origin.dy))
    }
    func center(_ selector: String) -> XCUICoordinate? {
        let p = js("(() => { const e = document.querySelector('\(selector)'); if (!e) return ''; const b = e.getBoundingClientRect(); return `${b.left + b.width / 2},${b.top + b.height / 2}`; })()").split(separator: ",").compactMap { Double($0) }
        return p.count == 2 ? at(p[0], p[1]) : nil
    }
    func tap(_ selector: String) { if let c = center(selector) { c.tap() } else { check("find \(selector)", false) } }
    /// Safari greets a new user with a tip in the lower right that swallows taps until one lands outside it.
    func calibrate() -> Bool {
        let close = safari.buttons["Close"].firstMatch
        if close.exists && close.isHittable { close.tap(); wait(0.6) }
        for _ in 1...4 {
            origin = .zero
            js("window.__touches = []; 0")
            let want = CGPoint(x: safari.frame.width * 0.4, y: safari.frame.height * 0.62)
            at(want.x, want.y).tap(); wait(0.8)
            let got = js("(() => { const t = window.__touches.find((t) => t.type === 'touchstart'); return t ? t.at : ''; })()").split(separator: ",").compactMap { Double($0) }
            guard got.count == 2 else { continue }
            origin = CGVector(dx: want.x - got[0], dy: want.y - got[1])
            log("page origin on screen \(origin.dx), \(origin.dy); screen \(safari.frame.size)")
            return true
        }
        return false
    }
    let state = "JSON.stringify((() => { const g = __zg.game, a = g.audio; return { state: g.state, paused: g.paused, time: +g.world.time.toFixed(2), kmh: Math.round(g.world.player.speed * 6.1), sound: a.status, clock: +(a.mix?.ctx.currentTime ?? 0).toFixed(2), music: a.voice?.name, mode: g.input.mode, size: [innerWidth, innerHeight], scale: visualViewport.scale, scroll: [scrollX, scrollY] }; })())"

    func openGame() {
        continueAfterFailure = true
        safari.launch(); wait(2)
        XCUIDevice.shared.orientation = .portrait
        // A blank page comes first and moves on by itself, so there is something to swipe back to.
        send("/__open", Data())
        check("page boots", until("!!window.__zg", 150))
    }

    func testPlay() throws {
        openGame()
        shot("01-portrait")
        check("portrait shows the rotate prompt", js("getComputedStyle(document.querySelector('.rotate')).display") == "grid")

        XCUIDevice.shared.orientation = .landscapeLeft; wait(3)
        shot("02-title")
        log("facts " + js("JSON.stringify((() => { const gl = __zg.stage.renderer.getContext(), s = getComputedStyle(document.documentElement), i = document.createElement('i'); i.style.cssText = 'position:fixed;padding:var(--st) var(--sr) var(--sb) var(--sl)'; document.body.append(i); const c = getComputedStyle(i), safe = [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft]; i.remove(); return { ua: navigator.userAgent, webgl: gl.getParameter(gl.VERSION), gpu: __zg.stage.gpu, preset: __zg.quality, target: [__zg.stage.post.hdr.width, __zg.stage.post.hdr.height], glError: gl.getError(), history: history.length, size: [innerWidth, innerHeight], view: [document.getElementById('view').clientWidth, document.getElementById('view').clientHeight], dpr: devicePixelRatio, safe, coarse: matchMedia('(pointer: coarse)').matches, session: navigator.audioSession?.type, secure: isSecureContext }; })())"))
        log("before touching " + js(state))
        guard calibrate() else { shot("no-tap"); check("the page feels a tap", false); return }
        wait(1.2)
        log("after one tap " + js(state))
        check("one tap starts the sound", until("__zg.game.audio.status === 'running'", 15), js("__zg.game.audio.status"))
        let c0 = Double(js("String(__zg.game.audio.mix.ctx.currentTime)")) ?? 0; wait(1)
        let c1 = Double(js("String(__zg.game.audio.mix.ctx.currentTime)")) ?? 0
        check("the audio clock runs", c1 > c0 + 0.3, "\(c0) to \(c1), session \(js("String(navigator.audioSession?.type)"))")

        tap("[data-a=settings]"); wait(1); shot("03-settings")
        check("settings open", js("String(!!document.querySelector('.sheet'))") == "true")
        let v0 = js("String(__zg.settings.music)")
        if let k = center("[data-s=music]") { k.press(forDuration: 0.1, thenDragTo: k.withOffset(CGVector(dx: -40, dy: 0))) }; wait(0.4)
        log("music slider \(v0) to \(js("String(__zg.settings.music)"))")
        at(560, 210).press(forDuration: 0.05, thenDragTo: at(560, 60)); wait(1)
        log("sheet scrolled to \(js("String(document.querySelector('.sheet').scrollTop)"))"); shot("04-settings-scrolled")
        tap("[data-a=close]"); wait(0.6)
        tap("[data-a=garage]"); wait(1.2); shot("05-garage")
        check("garage opens", js("__zg.game.state") == "garage")
        tap("[data-h=solstice]"); wait(1); check("machine picked", js("__zg.game.world.player.spec.hull") == "solstice"); tap("[data-h=lance]"); wait(0.5)
        tap("[data-a=race]"); wait(1.5); shot("06-intro")
        tap(".pad .halt")
        check("race starts", until("__zg.game.state === 'race'", 20))
        check("green light", until("__zg.game.world.time > 0.5", 90)); shot("07-race")

        js("window.__touches = []; window.__peak = 0; window.__both = false; window.__pads = {}; setInterval(() => { const t = __zg.game.input.touch; __peak = Math.max(__peak, Math.abs(t.steer)); for (const k in t.held) if (t.held[k]) { __pads[k] = 1; if (t.steer) __both = true; } }, 8); 0")
        at(150, 260).press(forDuration: 0.1, thenDragTo: at(200, 260), withVelocity: 200, thenHoldForDuration: 0.8)
        check("a sliding thumb steers", (Double(js("String(__peak)")) ?? 0) > 0.7, js("String(__peak)"))
        for p in ["boost", "airL", "airR", "brake"] { center(".pad .\(p)")?.press(forDuration: 0.3) }
        wait(0.3); check("every button answers", js("Object.keys(__pads).sort().join()") == "airL,airR,boost,brake", js("Object.keys(__pads).join()"))
        if let c = js("(() => { const b = document.querySelector('.pad .boost').getBoundingClientRect(); return `${b.left + b.width / 2},${b.top + b.height / 2}`; })()").split(separator: ",").compactMap({ Double($0) }) as [Double]?, c.count == 2 {
            // Synthesised touches use portrait coordinates whichever way the phone is held.
            let tall = safari.frame.height, p = { (x: Double, y: Double) in CGPoint(x: tall - (y + self.origin.dy), y: x + self.origin.dx) }
            js("window.__touches = []; window.__both = false; window.__after = null; setInterval(() => { const t = __zg.game.input.touch; if (t.held.boost && Math.abs(t.steer) > 0.5) __both = true; else if (__both && window.__after === null) __after = t.steer; }, 8); 0")
            let sent = twoFingers(p(150, 250), p(196, 250), p(c[0], c[1]), 1); wait(0.5)
            log("two fingers: \(sent), most at once \(js("String(Math.max(0, ...__touches.map((t) => t.n)))")), first at \(js("String(__touches[0]?.at)"))")
        }
        check("boost works while steering", js("String(__both)") == "true")
        check("lifting one finger keeps the other steering", (Double(js("String(Math.abs(__after ?? 0))")) ?? 0) > 0.5, js("String(__after)"))
        at(400, 150).doubleTap(); wait(0.6)
        check("no zoom, no scroll", js("String(visualViewport.scale === 1 && scrollX === 0 && scrollY === 0)") == "true", js(state))
        at(120, 250).press(forDuration: 1.4); wait(0.3); shot("08-long-press")
        let loads = js("String(window.__loads)")
        safari.coordinate(withNormalizedOffset: CGVector(dx: 0.001, dy: 0.6)).press(forDuration: 0.02, thenDragTo: at(420, 240)); wait(2)
        check("no swipe back", js("String(!!window.__zg && location.pathname === '/')") == "true" && js("String(window.__loads)") == loads)
        shot("09-race-later"); log("racing " + js(state))
        log("fps " + js("(document.querySelector('.stats-box')?.textContent ?? '').replaceAll('\\n', ' | ')"))

        tap(".pad .halt"); wait(0.8); shot("10-paused")
        check("pause button", js("String(__zg.game.paused)") == "true")
        tap("[data-a=resume]"); wait(0.6); check("resume", js("String(__zg.game.paused)") == "false")
        XCUIDevice.shared.press(.home); wait(4); safari.activate(); wait(2.5)
        shot("11-back-from-home"); log("back from the home screen " + js(state))
        check("leaving the app pauses", js("String(__zg.game.paused)") == "true")
        tap("[data-a=resume]"); wait(2)
        let d0 = Double(js("String(__zg.game.audio.mix.ctx.currentTime)")) ?? 0; wait(1)
        let d1 = Double(js("String(__zg.game.audio.mix.ctx.currentTime)")) ?? 0
        check("sound comes back", d1 > d0 + 0.3, "\(d0) to \(d1), \(js("__zg.game.audio.status"))")
        XCUIDevice.shared.orientation = .portrait; wait(2); shot("12-turned-upright")
        check("turning upright pauses", js("String(__zg.game.paused)") == "true")
        XCUIDevice.shared.orientation = .landscapeRight; wait(2.5); shot("13-other-landscape")
        log("other way round " + js(state))
        tap("[data-a=resume]"); wait(0.6)

        // Close to the flag, so the finish and the results are seen in Safari too.
        js("(() => { const w = __zg.game.world, L = __zg.track.length; for (const s of w.ships) { s.dist += L * 3 - 600; s.lap = 3; s.lapStart = 0; s.lapTimes.push(40, 40); s.savePose(); } __zg.stage.rig.snap(w.player); return 0; })()")
        check("results appear", until("__zg.game.state === 'results'", 60)); wait(2); shot("14-results")
        tap("[data-a=restart]"); check("race again", until("__zg.game.state !== 'results'", 10))
        log("end " + js(state) + " glError " + js("String(__zg.stage.renderer.getContext().getError())"))
        check("the page never reloaded", js("String(window.__loads)") == "1", js("String(window.__loads)"))
    }

    /// Full screen on an iPhone means the home screen, where there are no browser bars. Reported, not asserted: the share sheet changes a lot.
    func testHomeScreen() throws {
        openGame()
        XCUIDevice.shared.orientation = .landscapeLeft; wait(3)
        guard calibrate() else { check("the page feels a tap", false); return }
        origin = .zero
        let any = { (label: String) in self.safari.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND isEnabled == true", label)).firstMatch }
        safari.buttons.matching(NSPredicate(format: "identifier == 'ShareButton' OR label == 'Share'")).firstMatch.tap(); wait(2); shot("20-share")
        let sheet = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)), up = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25))
        for i in 0..<6 where !any("Add to Home Screen").isHittable {
            if i == 2, any("View More").isHittable { any("View More").tap() } else { sheet.press(forDuration: 0.05, thenDragTo: up) }
            wait(1)
        }
        shot("21-share-scrolled")
        guard any("Add to Home Screen").isHittable else { log("home screen: no such entry in the share sheet"); return }
        any("Add to Home Screen").tap(); wait(7); shot("22-add")
        // Another process draws this form, and asking for its elements ends the test, so the Add button is hit by position.
        at(804, 46).tap(); wait(3); shot("23-added")
        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.press(.home); wait(2)
        let board = XCUIApplication(bundleIdentifier: "com.apple.springboard"), icon = board.icons["Zerogravity"].firstMatch
        guard icon.waitForExistence(timeout: 5) else { shot("24-no-icon"); log("home screen: no icon"); return }
        for _ in 0..<4 where !icon.isHittable { board.swipeLeft(); wait(1.2) }
        shot("24-icon")
        icon.tap(); wait(1); XCUIDevice.shared.orientation = .landscapeLeft
        check("home screen version boots", until("String(navigator.standalone === true && !!window.__zg)", 90)); wait(2)
        let screen = board.coordinate(withNormalizedOffset: .zero)
        screen.withOffset(CGVector(dx: 520, dy: 200)).tap(); wait(1.5); shot("25-home-screen-title")
        check("sound starts there too", until("String(__zg.game.audio.status === 'running')", 10), js("__zg.game.audio.status"))
        js("__zg.settings.best = 1; __zg.game.toRace(true); 0"); _ = until("__zg.game.world.time > 2", 40); shot("26-home-screen-race")
        log("home screen " + js(state) + " " + js("JSON.stringify((() => { const i = document.createElement('i'); i.style.cssText = 'position:fixed;padding:var(--st) var(--sr) var(--sb) var(--sl)'; document.body.append(i); const c = getComputedStyle(i); const o = { standalone: navigator.standalone, safe: [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft], view: [document.getElementById('view').clientWidth, document.getElementById('view').clientHeight], screen: [screen.width, screen.height] }; i.remove(); return o; })())"))
    }
}
