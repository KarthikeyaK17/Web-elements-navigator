// scripts/gesture-inject.js
(async function () {
    if (window.swGestureRunning) return;
    window.swGestureRunning = true;

    try {
        const vision = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3");
        const { FilesetResolver, HandLandmarker } = vision;

        const visionLoader = await FilesetResolver.forVisionTasks(
            "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm"
        );

        const handLandmarker = await HandLandmarker.createFromOptions(visionLoader, {
            baseOptions: {
                modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
                delegate: "GPU"
            },
            runningMode: "VIDEO",
            numHands: 1
        });

        // UI Container - Enhanced floating preview polish
        const container = document.createElement("div");
        container.id = "sw-gesture-container";
        // Place in bottom right
        container.style.position = "fixed";
        container.style.bottom = "20px";
        container.style.right = "20px";
        container.style.width = "180px";
        container.style.height = "165px"; // Adjust for camera + label
        container.style.backgroundColor = "rgba(10, 10, 10, 0.45)"; // Slightly more transparent
        container.style.backdropFilter = "blur(16px)";
        container.style.webkitBackdropFilter = "blur(16px)";
        // Add rounded corners and soft shadow
        container.style.borderRadius = "12px";
        container.style.boxShadow = "0 8px 20px rgba(0,0,0,0.25)";
        container.style.zIndex = "999999";
        container.style.display = "flex";
        container.style.flexDirection = "column";
        container.style.overflow = "hidden";
        container.style.fontFamily = "sans-serif";
        // Add subtle border
        container.style.border = "1px solid rgba(255,255,255,0.15)";

        // Create a wrapper to control video scaling inside the fixed height
        const videoWrapper = document.createElement("div");
        videoWrapper.style.flex = "1";
        videoWrapper.style.minHeight = "0"; // allow flexing
        videoWrapper.style.position = "relative";
        videoWrapper.style.overflow = "hidden";
        container.appendChild(videoWrapper);

        // Create the video element
        const video = document.createElement("video");
        video.style.position = "absolute";
        video.style.top = "0";
        video.style.left = "0";
        video.style.width = "100%";
        video.style.height = "100%";
        video.style.objectFit = "cover";
        video.style.transform = "scaleX(-1)"; // mirror camera
        video.autoplay = true;
        videoWrapper.appendChild(video);

        // Create the label section
        const labelContainer = document.createElement("div");
        labelContainer.style.backgroundColor = "#1a1a1a";
        labelContainer.style.padding = "6px 8px";
        labelContainer.style.display = "flex";
        labelContainer.style.flexDirection = "column";
        labelContainer.style.alignItems = "center";
        labelContainer.style.justifyContent = "center";
        labelContainer.style.borderTop = "1px solid rgba(255,255,255,0.1)";
        container.appendChild(labelContainer);

        const modeLabel = document.createElement("div");
        modeLabel.innerText = "Gesture Mode Active";
        modeLabel.style.color = "#00ffa3";
        modeLabel.style.fontSize = "11px";
        modeLabel.style.fontWeight = "bold";
        modeLabel.style.textTransform = "uppercase";
        modeLabel.style.letterSpacing = "0.5px";
        modeLabel.style.marginBottom = "2px";
        labelContainer.appendChild(modeLabel);

        const detectedLabel = document.createElement("div");
        detectedLabel.innerText = "Waiting...";
        detectedLabel.style.color = "rgba(255,255,255,0.7)";
        detectedLabel.style.fontSize = "10px";
        detectedLabel.style.whiteSpace = "nowrap";
        labelContainer.appendChild(detectedLabel);

        document.body.appendChild(container);

        // Feedback Overlay - Add transitions
        const feedbackEl = document.createElement("div");
        feedbackEl.id = "sw-gesture-feedback";
        feedbackEl.style.position = "fixed";
        feedbackEl.style.bottom = "80px";
        feedbackEl.style.left = "50%";
        feedbackEl.style.transform = "translateX(-50%) translateY(-10px)";
        feedbackEl.style.padding = "10px 24px";
        feedbackEl.style.backgroundColor = "rgba(0, 0, 0, 0.8)";
        feedbackEl.style.backdropFilter = "blur(8px)";
        feedbackEl.style.color = "#00ffa3";
        feedbackEl.style.borderRadius = "24px";
        feedbackEl.style.fontSize = "15px";
        feedbackEl.style.fontWeight = "600";
        feedbackEl.style.letterSpacing = "0.5px";
        feedbackEl.style.zIndex = "999999";
        feedbackEl.style.opacity = "0"; // initial hidden state
        feedbackEl.style.pointerEvents = "none"; // allow clicks through
        // Add smooth transitions
        feedbackEl.style.transition = "opacity 0.2s ease, transform 0.2s ease";
        feedbackEl.style.boxShadow = "0 4px 15px rgba(0,255,163,0.15)";
        feedbackEl.style.border = "1px solid rgba(0,255,163,0.3)";
        document.body.appendChild(feedbackEl);

        let feedbackTimeout;
        function showFeedback(text) {
            // Update the small UI label
            detectedLabel.innerText = text;
            detectedLabel.style.color = "white";

            // Update the main floating feedback overlay
            feedbackEl.innerText = text;
            feedbackEl.style.opacity = "1";
            feedbackEl.style.transform = "translateX(-50%) translateY(0px)";

            if (feedbackTimeout) clearTimeout(feedbackTimeout);
            feedbackTimeout = setTimeout(() => {
                feedbackEl.style.opacity = "0";
                feedbackEl.style.transform = "translateX(-50%) translateY(10px)"; // Smooth fade out
                setTimeout(() => { // Update text after fade completes
                    detectedLabel.innerText = "Waiting...";
                    detectedLabel.style.color = "rgba(255,255,255,0.7)";
                }, 200);
            }, 1000); // 1 second display
        }

        let stream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ video: true });
            video.srcObject = stream;
            await new Promise(r => video.onloadedmetadata = r);
            video.play();
        } catch (err) {
            console.error("Camera access error:", err);
            window.postMessage({ type: "SW_GESTURE_ERROR", message: "Camera permission denied" }, "*");
            return;
        }

        let lastVideoTime = -1;
        let isDetecting = true;
        let lastGestureTime = 0;

        window.addEventListener("message", (e) => {
            if (e.data && e.data.type === "SW_STOP_GESTURE") {
                isDetecting = false;
                if (stream) stream.getTracks().forEach(t => t.stop());
                if (container) container.remove();
                if (feedbackEl) feedbackEl.remove();
                window.swGestureRunning = false;
                // Clear buffers to prevent "ghost" gestures on restart
                staticBuffer.length = 0;
                pastWristsX.length = 0;
                pastWristsY.length = 0;
            }
        });

        function detectStaticGestureFrame(landmarks) {
            const [
                wrist, thumbCMC, thumbMCP, thumbIP, thumbTip,
                indexMCP, indexPIP, indexDIP, indexTip,
                middleMCP, middlePIP, middleDIP, middleTip,
                ringMCP, ringPIP, ringDIP, ringTip,
                pinkyMCP, pinkyPIP, pinkyDIP, pinkyTip
            ] = landmarks;

            const indexFolded = indexTip.y > indexPIP.y;
            const middleFolded = middleTip.y > middlePIP.y;
            const ringFolded = ringTip.y > ringPIP.y;
            const pinkyFolded = pinkyTip.y > pinkyPIP.y;

            const thumbFolded = thumbTip.y > thumbIP.y || (Math.abs(thumbTip.x - thumbIP.x) < 0.05);

            const thumbUp = thumbTip.y < thumbIP.y && indexFolded && middleFolded && ringFolded && pinkyFolded;
            const openPalm = !indexFolded && !middleFolded && !ringFolded && !pinkyFolded && (Math.abs(thumbTip.x - indexTip.x) > 0.05);

            const closedFist = thumbFolded && indexFolded && middleFolded && ringFolded && pinkyFolded;
            const indexFingerUp = !indexFolded && middleFolded && ringFolded && pinkyFolded;
            const twoFingersUp = !indexFolded && !middleFolded && ringFolded && pinkyFolded;
            const rockOn = !indexFolded && middleFolded && ringFolded && !pinkyFolded;

            // Pinch: thumb tip and index tip are very close, other fingers are open or folded (doesn't matter as much, but usually folded)
            const isPinching = Math.abs(thumbTip.x - indexTip.x) < 0.04 && Math.abs(thumbTip.y - indexTip.y) < 0.04;

            if (openPalm) return "Open Palm";
            if (thumbUp) return "Thumbs Up";
            if (closedFist) return "Closed Fist";
            if (twoFingersUp) return "Two Fingers Up";
            if (indexFingerUp) return "Index Finger Up";
            if (rockOn) return "Rock On";
            if (isPinching) return "Pinch Gesture";

            return null;
        }

        // Static Gesture Buffer (Store last 5 frames)
        const staticBuffer = [];
        function getStableStaticGesture(currentFrameGesture) {
            staticBuffer.push(currentFrameGesture);
            if (staticBuffer.length > 5) staticBuffer.shift();

            if (staticBuffer.length < 5) return null; // Wait to fill buffer

            // Count occurrences
            const counts = {};
            let maxCount = 0;
            let majorityGesture = null;
            for (const g of staticBuffer) {
                if (!g) continue;
                counts[g] = (counts[g] || 0) + 1;
                if (counts[g] > maxCount) {
                    maxCount = counts[g];
                    majorityGesture = g;
                }
            }

            // If at least 2 out of 5 frames match and it's not null
            if (maxCount >= 2 && majorityGesture) {
                return majorityGesture;
            }
            return null;
        }

        // Dynamic Tracking Buffer (Store last 15 frames for wrist)
        let pastWristsX = [];
        let pastWristsY = [];

        // Throttling flag if CPU gets constrained
        let skipFrame = false;

        function renderLoop() {
            if (!isDetecting) return;
            // Throttle: skip alternating frames if needed for performance (currently simple RequestAnimationFrame is usually fine, but flag is here)
            // skipFrame = !skipFrame;
            // if (skipFrame) { requestAnimationFrame(renderLoop); return; }

            if (video.currentTime !== lastVideoTime) {
                lastVideoTime = video.currentTime;
                let results;
                try {
                    results = handLandmarker.detectForVideo(video, performance.now());
                } catch (e) { /* ignore single frame drops */ }

                if (results && results.landmarks && results.landmarks.length > 0) {
                    const landmarks = results.landmarks[0];

                    // Use the wrist (landmark 0) to track hand movement robustly
                    const wristX = landmarks[0].x;
                    const wristY = landmarks[0].y;
                    pastWristsX.push(wristX);
                    pastWristsY.push(wristY);

                    if (pastWristsX.length > 15) pastWristsX.shift();
                    if (pastWristsY.length > 15) pastWristsY.shift();

                    const rawStatic = detectStaticGestureFrame(landmarks);

                    // Emit cursor position every frame for smooth tracking
                    // ONLY when Two Fingers Up is detected
                    if (rawStatic === "Two Fingers Up") {
                        window.postMessage({ 
                            type: "SW_CURSOR_MOVE", 
                            x: landmarks[8].x, // indexTip x
                            y: landmarks[8].y  // indexTip y
                        }, "*");
                    }

                    const now = Date.now();
                    if (now - lastGestureTime > 1500) {
                        const stableStatic = getStableStaticGesture(rawStatic);

                        if (stableStatic) {
                            window.postMessage({ type: "SW_GESTURE", gesture: stableStatic }, "*");
                            showFeedback(`Gesture: ${stableStatic}`);
                            lastGestureTime = now;

                            // Clear buffers to prevent immediate accidental triggers
                            staticBuffer.length = 0;
                            pastWristsX.length = 0;
                            pastWristsY.length = 0;

                        } else if (pastWristsX.length === 15) {
                            // Movement Smoothing: average velocities using last 10 frames
                            let avgVX = 0;
                            let avgVY = 0;
                            let count = 0;

                            // Calculate average velocity per frame based on differences
                            for (let i = 5; i < 15; i++) {
                                avgVX += (pastWristsX[i] - pastWristsX[i - 1]);
                                avgVY += (pastWristsY[i] - pastWristsY[i - 1]);
                                count++;
                            }
                            avgVX = avgVX / count;
                            avgVY = avgVY / count;

                            // Multiply by 15 roughly to compare against previous delta threshold logic
                            const estDx = avgVX * 15;
                            const estDy = avgVY * 15;

                            // Detect Hand Circle Motion
                            let pathLength = 0;
                            let minX = pastWristsX[0], maxX = pastWristsX[0];
                            let minY = pastWristsY[0], maxY = pastWristsY[0];
                            for (let i = 1; i < 15; i++) {
                                pathLength += Math.hypot(pastWristsX[i] - pastWristsX[i - 1], pastWristsY[i] - pastWristsY[i - 1]);
                                minX = Math.min(minX, pastWristsX[i]);
                                maxX = Math.max(maxX, pastWristsX[i]);
                                minY = Math.min(minY, pastWristsY[i]);
                                maxY = Math.max(maxY, pastWristsY[i]);
                            }
                            const netDisp = Math.hypot(pastWristsX[14] - pastWristsX[0], pastWristsY[14] - pastWristsY[0]);
                            const isCircle = pathLength > 0.5 && netDisp < 0.3 && (maxX - minX) > 0.1 && (maxY - minY) > 0.1;

                            if (isCircle) {
                                window.postMessage({ type: "SW_GESTURE", gesture: "Hand Circle Motion" }, "*");
                                showFeedback(`Gesture: Hand Circle Motion`);
                                lastGestureTime = now;

                                staticBuffer.length = 0;
                                pastWristsX.length = 0;
                                pastWristsY.length = 0;
                            } else if (Math.abs(estDx) > 0.35 && Math.abs(estDx) > Math.abs(estDy)) {
                                // MediaPipe Camera X is unmirrored by default internally:
                                const swipeDir = estDx > 0 ? "Swipe Right" : "Swipe Left";
                                window.postMessage({ type: "SW_GESTURE", gesture: swipeDir }, "*");
                                showFeedback(`Gesture: ${swipeDir}`);
                                lastGestureTime = now;

                                staticBuffer.length = 0;
                                pastWristsX.length = 0;
                                pastWristsY.length = 0;
                            } else if (Math.abs(estDy) > 0.35 && Math.abs(estDy) > Math.abs(estDx)) {
                                // Y=0 is top, Y=1 is bottom
                                const swipeDir = estDy < 0 ? "Scroll Up" : "Scroll Down";
                                window.postMessage({ type: "SW_GESTURE", gesture: swipeDir }, "*");
                                showFeedback(`Gesture: ${swipeDir}`);
                                lastGestureTime = now;

                                staticBuffer.length = 0;
                                pastWristsX.length = 0;
                                pastWristsY.length = 0;
                            }
                        }
                    } else {
                        // In cooldown, clear buffers so movement isn't buffered across the cooldown
                        pastWristsX.length = 0;
                        pastWristsY.length = 0;
                        staticBuffer.length = 0;
                    }
                }
            }
            requestAnimationFrame(renderLoop);
        }

        // Slight intro delay before polling
        setTimeout(() => {
            renderLoop();
        }, 500);

    } catch (err) {
        console.error("SoulWhisper Gesture Init Error:", err);
    }
})();
