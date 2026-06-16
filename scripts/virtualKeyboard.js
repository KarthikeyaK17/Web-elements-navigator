// Virtual Keyboard Module
(function () {
    if (!window.soulWhisper) window.soulWhisper = {};

    let isKeyboardActive = false;
    let container = null;
    let cursor = null;
    let keys = [];
    let currentHoveredKey = null;

    // Smoothed Cursor Position
    let currentX = window.innerWidth / 2;
    let currentY = window.innerHeight / 2;
    let targetX = currentX;
    let targetY = currentY;
    let animationFrameId = null;

    // Click debouncing
    let lastClickTime = 0;
    const CLICK_COOLDOWN = 600;

    const KEYBOARD_LAYOUT = [
        ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
        ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
        ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
        [
            { label: 'SPACE', value: ' ', class: 'sw-vk-special' },
            { label: 'BACKSPACE', value: 'BACKSPACE', class: 'sw-vk-special' },
            { label: 'ENTER', value: 'ENTER', class: 'sw-vk-special' },
            { label: 'CLOSE', value: 'CLOSE', class: 'sw-vk-special sw-vk-close' }
        ]
    ];

    function createKeyboardUI() {
        if (container) return;

        container = document.createElement('div');
        container.id = 'sw-vk-container';

        const statusLabel = document.createElement('div');
        statusLabel.id = 'sw-vk-status';
        statusLabel.innerText = "Virtual Keyboard Active - Two Fingers to Point, One Finger to Click";
        container.appendChild(statusLabel);

        keys = [];

        KEYBOARD_LAYOUT.forEach(rowKeys => {
            const row = document.createElement('div');
            row.className = 'sw-vk-row';

            rowKeys.forEach(keyObj => {
                const keyEl = document.createElement('div');
                keyEl.className = 'sw-vk-key';
                
                let label, value, xtraClass = '';
                if (typeof keyObj === 'string') {
                    label = keyObj;
                    value = keyObj;
                } else {
                    label = keyObj.label;
                    value = keyObj.value;
                    if (keyObj.class) xtraClass = ' ' + keyObj.class;
                }

                keyEl.className += xtraClass;
                keyEl.innerText = label;
                keyEl.dataset.value = value;

                // Make them clickable via mouse too for accessibility
                keyEl.addEventListener('click', () => handleKeyClick(value, keyEl));

                row.appendChild(keyEl);
                keys.push({ el: keyEl, value: value });
            });

            container.appendChild(row);
        });

        document.body.appendChild(container);

        cursor = document.createElement('div');
        cursor.id = 'sw-vk-cursor';
        document.body.appendChild(cursor);

        // Allow some time for DOM paint before adding visible class for transition
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                container.classList.add('sw-vk-visible');
            });
        });
    }

    function removeKeyboardUI() {
        if (!container) return;
        
        container.classList.remove('sw-vk-visible');
        cursor.style.display = 'none';

        // Wait for animation to finish
        setTimeout(() => {
            if (container) {
                container.remove();
                container = null;
            }
            if (cursor) {
                cursor.remove();
                cursor = null;
            }
            keys = [];
            currentHoveredKey = null;
        }, 400);
    }

    function injectToActiveElement(charValue) {
        // Use the tracked active field from content.js
        const active = window.soulWhisper.lastActiveField || document.activeElement;
        
        if (!active || active === document.body) return;

        const isInput = active.tagName === 'INPUT' || active.tagName === 'TEXTAREA';
        const isContentEditable = active.isContentEditable;

        // Restore focus explicitly before modifying
        try {
            if (typeof active.focus === 'function') {
                active.focus();
            }
        } catch (e) {}

        if (isInput) {
            if (charValue === 'BACKSPACE') {
                active.value = active.value.slice(0, -1);
            } else if (charValue === 'ENTER') {
                if (active.form) {
                    active.form.requestSubmit();
                } else {
                    active.value += '\n'; // for textarea
                }
            } else {
                active.value += charValue;
            }
            // Trigger input event
            active.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (isContentEditable) {
            if (charValue === 'BACKSPACE') {
                document.execCommand('delete', false, null);
            } else if (charValue === 'ENTER') {
                document.execCommand('insertLineBreak', false, null);
            } else {
                document.execCommand('insertText', false, charValue);
            }
        }
    }

    function handleKeyClick(value, keyEl) {
        if (value === 'CLOSE') {
            window.soulWhisper.virtualKeyboard.stop();
            return;
        }

        // Visual feedback
        if (keyEl) {
            keyEl.classList.add('sw-vk-active');
            setTimeout(() => keyEl.classList.remove('sw-vk-active'), 150);
        }

        cursor.classList.add('sw-vk-clicking');
        setTimeout(() => cursor.classList.remove('sw-vk-clicking'), 150);

        // Explicitly focus the last active field before injection
        if (window.soulWhisper.lastActiveField && typeof window.soulWhisper.lastActiveField.focus === 'function') {
            window.soulWhisper.lastActiveField.focus();
        }

        injectToActiveElement(value);
        if (typeof window.soulWhisper.resetSessionTimer === "function") {
            window.soulWhisper.resetSessionTimer();
        }

        if (typeof window.speak === "function") {
            window.speak(value, { interrupt: true, slow: false });
        }
    }

    function detectKeyHover(x, y) {
        if (!isKeyboardActive || !container) return;

        let foundHover = null;
        
        // Find which key is under the cursor
        for (let i = 0; i < keys.length; i++) {
            const rect = keys[i].el.getBoundingClientRect();
            if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                foundHover = keys[i];
                break;
            }
        }

        if (currentHoveredKey !== foundHover) {
            if (currentHoveredKey) {
                currentHoveredKey.el.classList.remove('sw-vk-hover');
            }
            if (foundHover) {
                foundHover.el.classList.add('sw-vk-hover');
            }
            currentHoveredKey = foundHover;
        }
    }

    function updateCursorAnimation() {
        if (!isKeyboardActive) {
            if (animationFrameId) cancelAnimationFrame(animationFrameId);
            return;
        }

        // Apply robust LERP for cursor stability
        currentX += (targetX - currentX) * 0.25;
        currentY += (targetY - currentY) * 0.25;

        if (cursor) {
            // Translate using fast CSS transform
            cursor.style.transform = `translate(${currentX}px, ${currentY}px)`;
            cursor.style.left = '0px';
            cursor.style.top = '0px';
        }

        detectKeyHover(currentX, currentY);

        animationFrameId = requestAnimationFrame(updateCursorAnimation);
    }

    window.soulWhisper.virtualKeyboard = {
        isActive: false,

        start: function () {
            if (this.isActive) return;
            this.isActive = true;
            isKeyboardActive = true;

            // Ensure gesture mode is running
            if (!window.soulWhisper.gestureEnabled && typeof window.soulWhisper.startGestureMode === "function") {
                window.soulWhisper.startGestureMode();
            }

            createKeyboardUI();
            
            // start animation loop
            currentX = window.innerWidth / 2;
            currentY = window.innerHeight / 2;
            targetX = currentX;
            targetY = currentY;
            
            cursor.style.display = 'block';
            if (animationFrameId) cancelAnimationFrame(animationFrameId);
            animationFrameId = requestAnimationFrame(updateCursorAnimation);

            if (typeof setStatus === "function") setStatus("Cursor Control Active", { openHud: false });
        },

        stop: function () {
            if (!this.isActive) return;
            this.isActive = false;
            isKeyboardActive = false;

            removeKeyboardUI();
            
            if (animationFrameId) cancelAnimationFrame(animationFrameId);
            animationFrameId = null;

            if (typeof setStatus === "function") setStatus("Virtual Keyboard Disabled", { openHud: false });
        },

        toggle: function () {
            if (this.isActive) this.stop();
            else this.start();
        },

        // Called from content script listener
        handleCursorMove: function(x, y) {
            if (!this.isActive) return;
            // The video is mirrored via CSS scaleX(-1). We must mirror the JS model's X coordinates.
            const screenX = Math.max(0, Math.min(1 - x, 1)) * window.innerWidth;
            const screenY = Math.max(0, Math.min(y, 1)) * window.innerHeight;
            
            targetX = screenX;
            targetY = screenY;
        },

        handleGesture: function(gestureStr) {
            if (!this.isActive) return false;

            if (gestureStr === "Index Finger Up") {
                const now = Date.now();
                if (now - lastClickTime > CLICK_COOLDOWN) {
                    if (currentHoveredKey) {
                        handleKeyClick(currentHoveredKey.value, currentHoveredKey.el);
                        lastClickTime = now;
                        if (typeof setStatus === "function") setStatus("Key Selected", { openHud: false });
                    }
                }
                return true; // We handled it
            }

            // Block other gestures from firing navigations when keyboard is up
            return true;
        }
    };

})();
