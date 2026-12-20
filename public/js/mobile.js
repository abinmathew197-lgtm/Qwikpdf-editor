// Add touch event listeners to all interactive elements
function setupTouchEvents() {
    // Text elements
    textElements.forEach(element => {
        element.addEventListener('touchstart', handleElementTouchStart);
        element.addEventListener('touchmove', handleElementTouchMove);
        element.addEventListener('touchend', handleElementTouchEnd);
    });

    // Image elements
    imageElements.forEach(element => {
        element.addEventListener('touchstart', handleElementTouchStart);
        element.addEventListener('touchmove', handleElementTouchMove);
        element.addEventListener('touchend', handleElementTouchEnd);
        
        // Add touch events for resize handles
        const resizeHandle = element.querySelector('.resize-handle');
        if (resizeHandle) {
            resizeHandle.addEventListener('touchstart', handleResizeTouchStart);
        }
    });

    // Whiteout elements
    whiteoutElements.forEach(element => {
        element.addEventListener('touchstart', handleElementTouchStart);
        element.addEventListener('touchmove', handleElementTouchMove);
        element.addEventListener('touchend', handleElementTouchEnd);
    });

    // Drawing elements
    drawingElements.forEach(element => {
        element.addEventListener('touchstart', handleElementTouchStart);
        element.addEventListener('touchmove', handleElementTouchMove);
        element.addEventListener('touchend', handleElementTouchEnd);
    });

    // Shape elements
    shapeElements.forEach(element => {
        element.addEventListener('touchstart', handleElementTouchStart);
        element.addEventListener('touchmove', handleElementTouchMove);
        element.addEventListener('touchend', handleElementTouchEnd);
        
        // Add touch events for resize handles
        const resizeHandle = element.querySelector('.resize-handle');
        if (resizeHandle) {
            resizeHandle.addEventListener('touchstart', handleResizeTouchStart);
        }
    });

    // Symbol elements
    symbolElements.forEach(element => {
        element.addEventListener('touchstart', handleElementTouchStart);
        element.addEventListener('touchmove', handleElementTouchMove);
        element.addEventListener('touchend', handleElementTouchEnd);
        
        // Add touch events for resize handles
        const resizeHandle = element.querySelector('.resize-handle');
        if (resizeHandle) {
            resizeHandle.addEventListener('touchstart', handleResizeTouchStart);
        }
    });
}

// Handle touch start for element dragging
function handleElementTouchStart(e) {
    if (e.touches.length !== 1) return;
    
    const touch = e.touches[0];
    isDragging = true;
    selectElement(this);
    
    const rect = this.getBoundingClientRect();
    dragOffsetX = touch.clientX - rect.left;
    dragOffsetY = touch.clientY - rect.top;
    
    e.preventDefault();
}

// Handle touch move for element dragging
function handleElementTouchMove(e) {
    if (!isDragging || !selectedElement || e.touches.length !== 1) return;
    
    const touch = e.touches[0];
    const pageContainer = selectedElement.parentNode;
    const canvas = canvases[parseInt(selectedElement.dataset.displayIndex)];
    const rect = canvas.getBoundingClientRect();
    
    let x = touch.clientX - rect.left - dragOffsetX;
    let y = touch.clientY - rect.top - dragOffsetY;
    
    // Constrain to canvas bounds
    const elementWidth = selectedElement.offsetWidth;
    const elementHeight = selectedElement.offsetHeight;
    
    x = Math.max(0, Math.min(x, canvas.width - elementWidth));
    y = Math.max(0, Math.min(y, canvas.height - elementHeight));
    
    selectedElement.style.left = x + 'px';
    selectedElement.style.top = y + 'px';
    
    e.preventDefault();
}

// Handle touch end for element dragging
function handleElementTouchEnd(e) {
    if (!isDragging) return;
    
    isDragging = false;
    if (selectedElement) {
        saveToUndoStack('modify', selectedElement);
    }
    e.preventDefault();
}

// Handle touch start for resize operations
function handleResizeTouchStart(e) {
    if (e.touches.length !== 1) return;
    
    const touch = e.touches[0];
    isResizing = true;
    selectElement(this.parentElement);
    
    if (this.parentElement.classList.contains('symbol-element')) {
        resizeStartWidth = parseInt(this.parentElement.style.fontSize || '24');
    } else {
        resizeStartWidth = parseInt(this.parentElement.style.width);
        resizeStartHeight = parseInt(this.parentElement.style.height);
    }
    
    dragOffsetX = touch.clientX;
    dragOffsetY = touch.clientY;
    
    e.preventDefault();
    e.stopPropagation();
}

// Update the global touchmove handler
document.addEventListener('touchmove', (e) => {
    if (isDragging && selectedElement) {
        handleElementTouchMove.call(selectedElement, e);
    } else if (isResizing && selectedElement) {
        handleResizeTouchMove(e);
    }
});

// Update the global touchend handler
document.addEventListener('touchend', (e) => {
    if (isDragging) {
        handleElementTouchEnd.call(selectedElement, e);
    } else if (isResizing) {
        handleResizeTouchEnd(e);
    }
});

// Handle touch move for resize operations
function handleResizeTouchMove(e) {
    if (!isResizing || !selectedElement || e.touches.length !== 1) return;
    
    const touch = e.touches[0];
    const dx = touch.clientX - dragOffsetX;
    const dy = touch.clientY - dragOffsetY;
    
    if (selectedElement.classList.contains('symbol-element')) {
        const newSize = Math.max(12, resizeStartWidth + dx * 0.5);
        selectedElement.style.fontSize = newSize + 'px';
    } else {
        const newWidth = Math.max(20, resizeStartWidth + dx);
        const newHeight = Math.max(20, resizeStartHeight + dy);
        
        selectedElement.style.width = newWidth + 'px';
        selectedElement.style.height = newHeight + 'px';
    }
    
    e.preventDefault();
}

// Handle touch end for resize operations
function handleResizeTouchEnd(e) {
    if (!isResizing) return;
    
    isResizing = false;
    if (selectedElement) {
        const type = selectedElement.classList.contains('image-element') ? 'image' : 
                    selectedElement.classList.contains('shape-element') ? 'shape' :
                    selectedElement.classList.contains('symbol-element') ? 'symbol' : null;
        
        if (type) {
            saveToUndoStack('modify', selectedElement, type);
        }
    }
    e.preventDefault();
}

// Update the PDF page clickable area touch handlers
function setupPageTouchHandlers() {
    document.querySelectorAll('.pdf-clickable-area').forEach(area => {
        area.addEventListener('touchstart', handlePageTouchStart, { passive: false });
        area.addEventListener('touchmove', handlePageTouchMove, { passive: false });
        area.addEventListener('touchend', handlePageTouchEnd, { passive: false });
    });
}

// Handle touch start on PDF pages
function handlePageTouchStart(e) {
    if (e.touches.length !== 1) return;
    
    const touch = e.touches[0];
    const displayIndex = parseInt(this.parentElement.dataset.displayIndex);
    const canvas = canvases[displayIndex];
    const rect = canvas.getBoundingClientRect();
    const x = touch.clientX - rect.left;
    const y = touch.clientY - rect.top;
    
    if (pendingSymbol) {
        handleSymbolPlacement(displayIndex, x, y);
        return;
    }
    
    if (addTextMode) {
        addTextElement(displayIndex, x, y);
    } else if (shapePlacementMode && currentShapeType) {
        addShapeAtPosition(displayIndex, x, y, currentShapeType);
    } else if (pendingImageFile) {
        addImageElement(displayIndex, x, y, pendingImageFile);
        pendingImageFile = null;
        pageSelectionModal.classList.add('d-none');
    } else if (whiteoutMode) {
        whiteoutStartX = x;
        whiteoutStartY = y;
        
        currentWhiteoutElement = document.createElement('div');
        currentWhiteoutElement.className = 'whiteout-element';
        currentWhiteoutElement.dataset.displayIndex = displayIndex;
        currentWhiteoutElement.style.left = whiteoutStartX + 'px';
        currentWhiteoutElement.style.top = whiteoutStartY + 'px';
        currentWhiteoutElement.style.width = '0';
        currentWhiteoutElement.style.height = '0';
        
        // Add delete button
        const deleteBtn = document.createElement('div');
        deleteBtn.className = 'delete-btn'; 
        deleteBtn.innerHTML = '×';
        deleteBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            deleteWhiteoutElement(this.parentElement);
        });
        currentWhiteoutElement.appendChild(deleteBtn);
        
        currentWhiteoutElement.addEventListener('click', (e) => {
            e.stopPropagation();
            selectElement(currentWhiteoutElement);
        });
        
        this.parentElement.appendChild(currentWhiteoutElement);
        whiteoutElements.push(currentWhiteoutElement);
        selectElement(currentWhiteoutElement);
    } else if (penMode || highlighterMode || signatureMode) {
        startDrawing(displayIndex, x, y);
    }
    
    e.preventDefault();
}

// Handle touch move on PDF pages
function handlePageTouchMove(e) {
    if (e.touches.length !== 1) return;
    
    const touch = e.touches[0];
    const displayIndex = parseInt(this.parentElement.dataset.displayIndex);
    const canvas = canvases[displayIndex];
    const rect = canvas.getBoundingClientRect();
    const x = touch.clientX - rect.left;
    const y = touch.clientY - rect.top;
    
    if (whiteoutMode && currentWhiteoutElement) {
        const width = Math.abs(x - whiteoutStartX);
        const height = Math.abs(y - whiteoutStartY);
        const left = Math.min(whiteoutStartX, x);
        const top = Math.min(whiteoutStartY, y);
        
        currentWhiteoutElement.style.left = left + 'px';
        currentWhiteoutElement.style.top = top + 'px';
        currentWhiteoutElement.style.width = width + 'px';
        currentWhiteoutElement.style.height = height + 'px';
    } else if ((penMode || highlighterMode || signatureMode) && isDrawing) {
        continueDrawing(x, y);
    }
    
    e.preventDefault();
}

// Handle touch end on PDF pages
function handlePageTouchEnd(e) {
    if (whiteoutMode && currentWhiteoutElement) {
        saveToUndoStack('add', currentWhiteoutElement, 'whiteout');
        currentWhiteoutElement = null;
    } else if (penMode || highlighterMode || signatureMode) {
        stopDrawing();
    }
    
    e.preventDefault();
}

// Initialize touch events when PDF is loaded
function initTouchSupport() {
    setupTouchEvents();
    setupPageTouchHandlers();
}

// Call this function after loading PDF or adding new elements
initTouchSupport();