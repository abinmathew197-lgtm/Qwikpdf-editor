

        // Initialize PDF.js worker
        pdfjsLib.GlobalWorkerOptions.workerSrc = '/js/pdf.worker.min.js';
        
        const canvasContainer = document.getElementById('canvasContainer');
        const thumbnailContainer = document.getElementById('thumbnailContainer');
        const toolbar = document.getElementById('toolbar');
        const fileInputContainer = document.getElementById('fileInputContainer');
        const pdfListContainer = document.getElementById('pdfListContainer');
        const pdfList = document.getElementById('pdfList');
        const pageSelectionModal = document.getElementById('pageSelectionModal');
        const pageSelectionGrid = document.getElementById('pageSelectionGrid');
        
        let pdfDocs = [];
        let allPages = [];
        let canvases = [];
        let textElements = [];
        let whiteoutElements = [];
        let imageElements = [];
        let drawingElements = [];
        let shapeElements = [];
        let undoStack = [];
        let redoStack = [];
        let selectedElement = null;
        let isDragging = false;
        let isResizing = false;
        let dragOffsetX = 0;
        let dragOffsetY = 0;
        let resizeStartWidth = 0;
        let resizeStartHeight = 0;
        let currentBold = false;
        let currentItalic = false;
        let pageViewports = [];
        let addTextMode = false;
        let whiteoutMode = false;
        let penMode = false;
        let signatureMode = false;
        let highlighterMode = false;
        let isDrawing = false;
        let currentDrawingElement = null;
        let drawingStartX = 0;
        let drawingStartY = 0;
        let currentWhiteoutElement = null;
        let whiteoutStartX = 0;
        let whiteoutStartY = 0;
        let sortable = null;
        let shapePlacementMode = false;
        let currentShapeType = null;
        let selectedPageForImage = null;
        let pendingImageFile = null;
let nextPageId = 1; // Counter for unique page IDs
        // Add to your existing variables
let symbolElements = [];
let pendingSymbol = null;
let hasUnsavedChanges = false;
let uploadedFiles = [];   // Global file list
// Add these variables at the top with your other variables
let pendingActionCallback = null;
// Add this variable to track OCR mode
let ocrMode = false;
// Add these variables at the top
let textPanelBold = false;
let textPanelItalic = false;
const unsavedChangesModal = new bootstrap.Modal(document.getElementById('unsavedChangesModal'));
//loader 
// let scrollTimeout;
// thumbnailContainer.addEventListener('scroll', () => {
//     clearTimeout(scrollTimeout);
//     scrollTimeout = setTimeout(updateThumbnailArrows, 50);
// });
// Function to detect if PDF supports direct text editing
async function detectTextEditingCapability(pdfIndex, pageNum) {
    try {
        const pdf = pdfDocs[pdfIndex].pdf;
        const page = await pdf.getPage(pageNum);
        
        // Try to extract text content from the page
        const textContent = await page.getTextContent();
        
        if (textContent.items && textContent.items.length > 0) {
            // Check if there's meaningful text (not just empty characters)
            const hasMeaningfulText = textContent.items.some(item => {
                const text = item.str.trim();
                return text.length > 0 && !/^[\.\s\,\-\_\=]*$/.test(text);
            });
            
            return hasMeaningfulText;
        }
        
        return false;
    } catch (error) {
        // If text extraction fails, it's likely a scanned PDF
        console.log('Text extraction failed, likely scanned PDF:', error);
        return false;
    }
}

// Function to check if PDF is scanned (image-based)
function isScannedPDF(pdfIndex, pageNum) {
    const pageContainer = canvasContainer.querySelector(`[data-pdf-index="${pdfIndex}"][data-page-num="${pageNum}"]`);
    return pageContainer && pageContainer.dataset.isScanned === 'true';
}

function showLoader() {
    const loader = document.getElementById('loaderOverlay');
    loader.classList.remove('d-none');
    loader.style.pointerEvents = 'auto'; // Prevent interactions
    document.body.style.overflow = 'hidden'; // Prevent scrolling
}

function hideLoader() {
    const loader = document.getElementById('loaderOverlay');
    loader.classList.add('d-none');
    loader.style.pointerEvents = 'none';
    document.body.style.overflow = '';
}
  // Add this JavaScript to detect touch devices and show the popup
  function isTouchDevice() {
    return 'ontouchstart' in window || navigator.maxTouchPoints > 0 || navigator.msMaxTouchPoints > 0;
  }

  function showTouchPopup() {
    document.getElementById('touchDevicePopup').style.display = 'block';
    document.getElementById('touchOverlay').style.display = 'block';
  }

  let resizeTimeout;
window.addEventListener('resize', function() {
    // Debounce the resize event to prevent excessive calls
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(function() {
        updateThumbnailArrows();
    }, 250); // Wait 250ms after resizing stops
});

  function closeTouchPopup() {
    document.getElementById('touchDevicePopup').style.display = 'none';
    document.getElementById('touchOverlay').style.display = 'none';
  }
// Show metadata modal with enhanced information
function showMetadata() {
    if (pdfDocs.length === 0) {
        showNotification('Please upload a PDF file first');
        return;
    }

    const modal = document.getElementById('metadataModal');
    const metadataBody = document.getElementById('metadataBody');
    metadataBody.innerHTML = '';

    // Process each PDF file
    pdfDocs.forEach((pdfDoc, index) => {
        const file = pdfDoc.file;
        const pdf = pdfDoc.pdf;
        
        // Create metadata item
        const item = document.createElement('div');
        item.className = 'metadata-item';
        
        // File name with icon
        const fileName = document.createElement('div');
        fileName.className = 'metadata-file-name';
        fileName.innerHTML = `<i class="fas fa-file-pdf"></i> ${file.name}`;
        item.appendChild(fileName);
        
        // Metadata details
        const details = document.createElement('div');
        details.className = 'metadata-details';
        
        // Basic file info
        details.appendChild(createMetadataDetail('File Size', formatFileSize(file.size)));
        details.appendChild(createMetadataDetail('File Type', file.type || 'application/pdf'));
        details.appendChild(createMetadataDetail('Last Modified', new Date(file.lastModified).toLocaleString()));
        
        // PDF-specific info
        const pageCount = getPageCountForPdf(index);
        details.appendChild(createMetadataDetail('Pages', pageCount));
        
        // Add document dimensions if available
        if (pdf && pageCount > 0) {
            // Get dimensions from first page as representative
            pdf.getPage(1).then(page => {
                const viewport = page.getViewport({ scale: 1.0 });
                const width = (viewport.width * 0.3528).toFixed(1); // Convert to mm
                const height = (viewport.height * 0.3528).toFixed(1); // Convert to mm
                const orientation = viewport.width > viewport.height ? 'Landscape' : 'Portrait';
                
                const dimensionsDetail = createMetadataDetail('Page Dimensions', 
                    `${width} × ${height} mm (${orientation})`);
                details.appendChild(dimensionsDetail);
                
                // Add standard paper size if close to known sizes
                const paperSize = getStandardPaperSize(viewport.width, viewport.height);
                if (paperSize) {
                    details.appendChild(createMetadataDetail('Standard Size', paperSize));
                }
            }).catch(() => {
                // If page info can't be retrieved, skip dimensions
            });
        }
        
        // Add document properties if available
        if (pdf) {
            pdf.getMetadata().then(metadata => {
                if (metadata && metadata.info) {
                    const info = metadata.info;
                    
                    if (info.Title) details.appendChild(createMetadataDetail('Title', info.Title));
                    if (info.Author) details.appendChild(createMetadataDetail('Author', info.Author));
                    if (info.Subject) details.appendChild(createMetadataDetail('Subject', info.Subject));
                    if (info.Keywords) details.appendChild(createMetadataDetail('Keywords', info.Keywords));
                    if (info.Creator) details.appendChild(createMetadataDetail('Creator', info.Creator));
                    if (info.Producer) details.appendChild(createMetadataDetail('Producer', info.Producer));
                    if (info.CreationDate) {
                        const date = new Date(info.CreationDate);
                        details.appendChild(createMetadataDetail('Creation Date', date.toLocaleString()));
                    }
                    if (info.ModDate) {
                        const date = new Date(info.ModDate);
                        details.appendChild(createMetadataDetail('Modification Date', date.toLocaleString()));
                    }
                }
            }).catch(() => {
                // If metadata can't be retrieved, skip
            });
        }
        
        item.appendChild(details);
        metadataBody.appendChild(item);
    });
    
    modal.classList.add('show');
}
// Helper function to create metadata detail element
function createMetadataDetail(label, value) {
    const detail = document.createElement('div');
    detail.className = 'metadata-detail';
    
    const labelEl = document.createElement('div');
    labelEl.className = 'metadata-label';
    labelEl.textContent = label;
    
    const valueEl = document.createElement('div');
    valueEl.className = 'metadata-value';
    valueEl.textContent = value;
    
    detail.appendChild(labelEl);
    detail.appendChild(valueEl);
    return detail;
}

// Helper function to format file size
function formatFileSize(bytes) {
    if (bytes === 0) return '0 Bytes';
    
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Helper function to get page count for a specific PDF
function getPageCountForPdf(pdfIndex) {
    if (!pdfDocs[pdfIndex] || !pdfDocs[pdfIndex].pdf) return 'N/A';
    
    let count = 0;
    for (let i = 0; i < allPages.length; i++) {
        if (allPages[i].pdfIndex === pdfIndex) {
            count++;
        }
    }
    return count;
}

// Close metadata modal
function closeMetadata() {
    const modal = document.getElementById('metadataModal');
    modal.classList.remove('show');
}

// Add event listeners
document.getElementById('metadataBtn').addEventListener('click', showMetadata);
document.querySelector('.metadata-close').addEventListener('click', closeMetadata);

// Close modal when clicking outside content
document.getElementById('metadataModal').addEventListener('click', function(e) {
    if (e.target === this) {
        closeMetadata();
    }
});
// Helper function to determine standard paper size
function getStandardPaperSize(widthPt, heightPt) {
    // Convert points to mm (1 pt = 0.3528 mm)
    const width = widthPt * 0.3528;
    const height = heightPt * 0.3528;
    
    // Common paper sizes in mm (with tolerance)
    const sizes = {
        'A0': [841, 1189],
        'A1': [594, 841],
        'A2': [420, 594],
        'A3': [297, 420],
        'A4': [210, 297],
        'A5': [148, 210],
        'Letter': [215.9, 279.4],
        'Legal': [215.9, 355.6],
        'Tabloid': [279.4, 431.8]
    };
    
    // Check both orientations
    for (const [name, [w, h]] of Object.entries(sizes)) {
        if (isClose(width, w) && isClose(height, h)) return name;
        if (isClose(width, h) && isClose(height, w)) return name + ' (Landscape)';
    }
    
    return null;
}
// Replace the existing toggleOCRMode function with this:
function toggleOCRMode() {
    if (pdfDocs.length === 0) {
        showNotification('Please upload a PDF first');
        ocrMode = false; // Ensure button doesn't stay selected
        updateButtonStates();
        return;
    }

    // Get the currently selected page (from thumbnails)
    const selectedThumbnail = document.querySelector('.thumbnail-item.selected');
    if (!selectedThumbnail && !ocrMode) {
        showNotification('Please select a page from thumbnails first');
        ocrMode = false; // Ensure button doesn't stay selected
        updateButtonStates();
        return;
    }

    ocrMode = !ocrMode;
    
    if (ocrMode) {
        // Disable all other modes when OCR is active
        clearAllEditingModes();
        
          const pageId = parseInt(selectedThumbnail.dataset.pageId);
            const displayIndex = allPages.findIndex(p => p.id === pageId);
        
        // Make OCR elements clickable
        if (allPages[displayIndex].ocrData) {
            allPages[displayIndex].ocrData.forEach(ocrWord => {
                if (ocrWord.element) {
                    ocrWord.element.style.pointerEvents = 'auto';
                }
            });
            showNotification('Text already extracted - click on words to edit');
            setupOCRWordClickHandlers(displayIndex);
        } else {
            extractTextWithOCR(displayIndex);
        }
    } else {
        // When turning OCR mode off, make OCR elements ignore mouse events
        allPages.forEach(page => {
            if (page.ocrData) {
                page.ocrData.forEach(ocrWord => {
                    if (ocrWord.element) {
                        ocrWord.element.style.pointerEvents = 'none';
                    }
                });
            }
        });
        
        showNotification('OCR mode disabled - normal editing restored');
    }
    
    updateButtonStates();
}

// Add this function to clear all editing modes
function clearAllEditingModes() {
    addTextMode = false;
    whiteoutMode = false;
    penMode = false;
    signatureMode = false;
    highlighterMode = false;
    shapePlacementMode = false;
    currentShapeType = null;
    pendingSymbol = null;
    
    // Reset cursor
    document.body.style.cursor = 'default';
    
    // Deselect any selected element
    if (selectedElement) {
        selectedElement.classList.remove('selected');
        selectedElement = null;
    }
    
    // Update button states
    updateButtonStates();
}
// Helper to check if dimensions are close (within 2mm tolerance)
function isClose(a, b) {
    return Math.abs(a - b) < 2;
}

// Rest of your existing helper functions...
// Add symbol to PDF
function addSymbol(type, character) {
    if (canvases.length === 0) return;
    
    // Enable symbol placement mode
    pendingSymbol = { type, character };
    document.body.style.cursor = 'crosshair';
    
    // Disable other modes
    addTextMode = false;
    whiteoutMode = false;
    penMode = false;
    highlighterMode = false;
    shapePlacementMode = false;
    currentShapeType = null;
    
    updateButtonStates();
}



// Update your existing click handler to include symbol placement
// In your existing PDF page click handler, add:


        // Set up drag and drop
        function allowDrop(event) {
            event.preventDefault();
            const dropZone = document.getElementById('dropZone');
            dropZone.style.borderColor = '#01796f';
            dropZone.style.backgroundColor = 'rgba(1, 121, 111, 0.1)';
        }

       function handleDrop(event) {
    event.preventDefault();

    const dropZone = document.getElementById('dropZone');
    dropZone.style.borderColor = '#ced4da';
    dropZone.style.backgroundColor = '#f8f9fa';

    const files = event.dataTransfer.files;

    if (files.length > 0) {
        const pdfFiles = Array.from(files).filter(file => file.type === 'application/pdf');

        if (pdfFiles.length > 0) {

            // 🔥 Add dropped files to global list
            pdfFiles.forEach(file => uploadedFiles.push(file));

            // 🔥 Also update the hidden file input
            const dt = new DataTransfer();
            uploadedFiles.forEach(f => dt.items.add(f));
            document.getElementById('pdfUpload').files = dt.files;

            // 🔥 Load all maintained files
            loadPDF();

        } else {
            alert('Please drop valid PDF files.');
        }
    }
}


        function addFileToInput(file) {
            const dataTransfer = new DataTransfer();
            const input = document.getElementById('pdfUpload');
            for (let i = 0; i < input.files.length; i++) {
                dataTransfer.items.add(input.files[i]);
            }
            dataTransfer.items.add(file);
            input.files = dataTransfer.files;
        }

        // Set up file input click
        document.getElementById('dropZone').addEventListener('click', function() {
            document.getElementById('pdfUpload').click();
        });

async function loadPDF() {

    const inputFiles = document.getElementById('pdfUpload').files;

    if (inputFiles.length === 0) return;

    // 🔥 Add new files to the global array
    for (let i = 0; i < inputFiles.length; i++) {
        uploadedFiles.push(inputFiles[i]);
    }

    // 🔥 Use the maintained global list
    const files = uploadedFiles;

    showLoader();
    resetAllStates();

    try {
        pdfDocs = [];
        allPages = [];
        pdfList.innerHTML = '';
        thumbnailContainer.innerHTML = '';
        canvasContainer.innerHTML = '';
        
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const fileReader = new FileReader();

            await new Promise((resolve, reject) => {
                fileReader.onload = async function(e) {
                    try {
                        const typedarray = new Uint8Array(e.target.result);
                        const pdf = await pdfjsLib.getDocument(typedarray).promise;

                        const supportsDirectEdit = await detectTextEditingCapabilityForPDF(pdf);

                        pdfDocs.push({
                            file: file,
                            pdf: pdf,
                            supportsDirectEdit: supportsDirectEdit,
                            isScanned: !supportsDirectEdit
                        });

                        const listItem = document.createElement('div');
                        const firstPage = await pdf.getPage(1);
                        const viewport = firstPage.getViewport({ scale: 1.0 });
                        const pageSize = getPageSizeDescription(viewport.width, viewport.height);

                        const pdfType = supportsDirectEdit ? 'Text PDF' : 'Scanned PDF';

                        listItem.className = 'pdf-list-item';
                        listItem.innerHTML = `
                            <div class="file-info">
                                <div class="file-name" title="${file.name}">${file.name}</div>
                                <div class="file-meta">
                                    <span class="file-meta-item"><i class="fas fa-file"></i>${pdf.numPages} pages</span>
                                    <span class="file-meta-item"><i class="fas fa-hdd"></i>${formatFileSize(file.size)}</span>
                                    <span class="file-meta-item"><i class="fas fa-hdd"></i>${pageSize}</span>
                                    <span class="file-meta-item pdf-type-indicator ${supportsDirectEdit ? 'text-pdf' : 'scanned-pdf'}">
                                        <i class="fas ${supportsDirectEdit ? 'fa-font' : 'fa-image'}"></i>${pdfType}
                                    </span>
                                </div>
                            </div>
                            <button class="remove-btn" onclick="removePDF(${i})">
                                <i class="fas fa-times"></i>
                            </button>
                        `;

                        pdfList.appendChild(listItem);

                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                };

                fileReader.onerror = reject;
                fileReader.readAsArrayBuffer(file);
            });
        }

        await loadAllPages();
        updateEditButtonVisibility();

        toolbar.classList.remove('disabled');
        fileInputContainer.classList.remove('d-none');
        pdfListContainer.classList.remove('d-none');
        thumbnailContainer.classList.remove('d-none');

        requestAnimationFrame(() => updateThumbnailArrows());

    } catch (error) {
        console.error('Error loading PDF:', error);
        showNotification('An error occurred while loading the PDF');
        resetAllStates();
    } finally {
        hideLoader();
    }
}

// Helper function to add edits to PDF page (reuse your existing editing logic)
async function addEditsToPDFPage(page, displayIndex, xScale, yScale, pdfHeight) {
    const { rgb } = PDFLib;
    
    // Function to safely parse position values
    const parsePosition = (value) => {
        const parsed = parseFloat(value);
        return isNaN(parsed) ? 0 : parsed;
    };

    // Add whiteout elements
    const pageWhiteouts = whiteoutElements.filter(el => 
        parseInt(el.dataset.displayIndex) === displayIndex &&
        !el.classList.contains('delete-btn')
    );
    
    for (const element of pageWhiteouts) {
        const x = parsePosition(element.style.left) * xScale;
        const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
        const width = parsePosition(element.style.width) * xScale;
        const height = parsePosition(element.style.height) * yScale;
        
        if (!isNaN(x) && !isNaN(y) && !isNaN(width) && !isNaN(height)) {
            page.drawRectangle({
                x,
                y,
                width,
                height,
                color: rgb(1, 1, 1),
                borderWidth: 0
            });
        }
    }

    // Add text elements (simplified version - you can expand this)
    const pageTextElements = textElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex);
    // ... add your text element processing logic here

    // Add image elements
    const pageImageElements = imageElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex);
    // ... add your image element processing logic here

    // Note: You can reuse more of your existing PDF generation logic from downloadEditedPDF function
}
// Function to update edit button visibility based on PDF type
function updateEditButtonVisibility() {
    const directEditBtn = document.getElementById('directTextEditBtn');
    const ocrBtn = document.getElementById('ocrBtn');
    
    if (pdfDocs.length === 0) {
        // No PDF loaded - hide both buttons

        directEditBtn.style.display = 'none';
        ocrBtn.style.display = 'none';
        return;
    }
   document.getElementById("addPageBtnText").textContent = "Add Page";
    // Check if any loaded PDF supports direct editing
    const hasTextPDF = pdfDocs.some(pdf => pdf.supportsDirectEdit);
    const hasScannedPDF = pdfDocs.some(pdf => pdf.isScanned);
    
    if (hasTextPDF && !hasScannedPDF) {
        // Only text PDFs - show direct edit, hide OCR
        directEditBtn.style.display = 'flex';
        ocrBtn.style.display = 'none';
        showNotification('Text PDF detected - use Direct Edit for text editing');
    } else if (hasScannedPDF && !hasTextPDF) {
        // Only scanned PDFs - show OCR, hide direct edit
        directEditBtn.style.display = 'none';
        ocrBtn.style.display = 'flex';
        showNotification('Scanned PDF detected - use OCR Edit to extract text');
    } else {
        // Mixed PDF types - show both buttons
        directEditBtn.style.display = 'flex';
        ocrBtn.style.display = 'flex';
        showNotification('Mixed PDF types - use appropriate editing tool for each page');
    }
    
    // Reset editing modes
    clearAllEditingModes();
}
// Helper function to detect PDF type
async function detectTextEditingCapabilityForPDF(pdf) {
    try {
        // Check first few pages to determine PDF type
        const pagesToCheck = Math.min(3, pdf.numPages);
        let textPages = 0;
        
        for (let i = 1; i <= pagesToCheck; i++) {
            const page = await pdf.getPage(i);
            const textContent = await page.getTextContent();
            
            if (textContent.items && textContent.items.length > 0) {
                const hasMeaningfulText = textContent.items.some(item => {
                    const text = item.str.trim();
                    return text.length > 2 && !/^[\.\s\,\-\_\=]*$/.test(text);
                });
                
                if (hasMeaningfulText) {
                    textPages++;
                }
            }
        }
        
        // If majority of checked pages have text, consider it a text PDF
        return textPages >= Math.ceil(pagesToCheck / 2);
    } catch (error) {
        return false;
    }
}

 function getPageSizeDescription(widthPt, heightPt) {
    // Convert points to mm (1 pt = 0.3528 mm)
    const width = widthPt * 0.3528;
    const height = heightPt * 0.3528;
    
    // Common paper sizes in mm (with tolerance)
    const sizes = {
        'A0': [841, 1189],
        'A1': [594, 841],
        'A2': [420, 594],
        'A3': [297, 420],
        'A4': [210, 297],
        'A5': [148, 210],
        'Letter': [216, 279.4],
        'Legal': [216, 355.6],
        'Tabloid': [279.4, 431.8]
    };
    
    // Check both orientations
    for (const [name, [w, h]] of Object.entries(sizes)) {
        if (Math.abs(width - w) < 5 && Math.abs(height - h) < 5) return name;
        if (Math.abs(width - h) < 5 && Math.abs(height - w) < 5) return name + ' (Landscape)';
    }
    
    // Custom size
    return `${Math.round(width)}×${Math.round(height)}mm`;
}
       async function loadAllPages() {
    allPages = [];
    for (let pdfIndex = 0; pdfIndex < pdfDocs.length; pdfIndex++) {
        const pdf = pdfDocs[pdfIndex].pdf;
        for (let i = 1; i <= pdf.numPages; i++) {
            allPages.push({
                id: nextPageId++, // Unique identifier
                pdfIndex: pdfIndex,
                pageNum: i,
                rotation: 0
            });
        }
    }
    await renderAllPages();
}


        async function handlePageReorder(newIndex, oldIndex) {
    // Simply move the item in the array without re-rendering
    const movedItem = allPages[oldIndex];
    allPages.splice(oldIndex, 1);
    allPages.splice(newIndex, 0, movedItem);
    
    // Update display indices in elements
    updateDisplayIndices();
    
    // Update the visual order without re-rendering
    const thumbnails = Array.from(thumbnailContainer.children);
    const movedThumbnail = thumbnails[oldIndex];
    thumbnailContainer.insertBefore(movedThumbnail, thumbnails[newIndex] || null);
}

function updateDisplayIndices() {
    // Update all elements' displayIndex references
    allPages.forEach((page, index) => {
        page.displayIndex = index;
    });
    
    // Update elements that reference displayIndex
    [textElements, whiteoutElements, imageElements, drawingElements, shapeElements, symbolElements].forEach(elementArray => {
        elementArray.forEach(el => {
            const pageId = el.dataset.pageId;
            const page = allPages.find(p => p.id.toString() === pageId);
            if (page) {
                el.dataset.displayIndex = page.displayIndex;
            }
        });
    });
}



async function renderAllPages() {
    // Store scroll position
    const thumbnailScroll = thumbnailContainer.scrollLeft;
    const canvasScroll = canvasContainer.scrollTop;
    
    // Clear containers
    canvasContainer.innerHTML = '';
    thumbnailContainer.innerHTML = '';
    
    // Reinitialize arrays
    canvases = new Array(allPages.length);
    pageViewports = new Array(allPages.length);

    // Render thumbnails in the new order
    for (let i = 0; i < allPages.length; i++) {
        const page = allPages[i];
        await renderThumbnail(page.pdfIndex, page.pageNum, i, page.rotation, page.id);
    }

    // Render main pages in the new order
    for (let i = 0; i < allPages.length; i++) {
        const page = allPages[i];
        await renderPage(page.pdfIndex, page.pageNum, i, page.rotation);
    }
    
    // Restore scroll positions
    thumbnailContainer.scrollLeft = thumbnailScroll;
    canvasContainer.scrollTop = canvasScroll;
    
    // Update all elements' displayIndex references
    updateAllDisplayIndices();
    // Initialize Sortable with proper ID tracking
// Update the sortable initialization
// Update the sortable initialization
if (sortable) {
    sortable.destroy();
}

let originalThumbnailOrder = [];
let currentDragItemId = null;
let originalIndex = null;
let newIndex = null;

sortable = new Sortable(thumbnailContainer, {
    animation: 150,
    ghostClass: 'sortable-ghost',
    dragClass: 'sortable-drag',
    
    onStart: function(evt) {
        evt.item.classList.add('dragging');
        originalThumbnailOrder = Array.from(thumbnailContainer.children).map(el => el.dataset.pageId);
        currentDragItemId = evt.item.dataset.pageId;
        originalIndex = evt.oldIndex;
    },
    
 onEnd: async function(evt) {
    evt.item.classList.remove('dragging');

    if (evt.oldIndex === undefined || evt.newIndex === undefined || evt.oldIndex === evt.newIndex) {
        updateThumbnailArrows();
        return;
    }

    try {
        // Find the moved page by its ID
        const movedItemId = evt.item.dataset.pageId;
        const movedIndex = allPages.findIndex(p => p.id.toString() === movedItemId);
        
        if (movedIndex === -1) {
            console.error('Could not find moved page in allPages! Page ID:', movedItemId);
            await restoreOriginalOrder();
            return;
        }

        await checkUnsavedChanges("Rearranging pages", async () => {
            // Move the page object in the allPages array
            const movedItem = allPages.splice(movedIndex, 1)[0];
            allPages.splice(evt.newIndex, 0, movedItem);

            updateDisplayIndices();
            
            // Re-render all canvas pages in new order
            for (let i = 0; i < allPages.length; i++) {
                const pageInfo = allPages[i];
                const pdf = pdfDocs[pageInfo.pdfIndex].pdf;
                const page = await pdf.getPage(pageInfo.pageNum);

                const scale = window.innerWidth < 768 ? 1 : 1.5;
                const rotation = pageInfo.rotation || 0;
                const viewport = page.getViewport({ scale: scale, rotation: rotation });
                pageViewports[i] = viewport;

                const canvas = canvases[i];
                if (canvas) {
                    canvas.width = viewport.width;
                    canvas.height = viewport.height;

                    const context = canvas.getContext('2d');
                    const renderContext = {
                        canvasContext: context,
                        viewport: viewport
                    };

                    await page.render(renderContext).promise;
                }
            }
             updateThumbnailArrows();
        }, () => {
            restoreOriginalOrder();
        });

       
    } catch (error) {
        console.error('Error during page reordering:', error);
        showNotification('An error occurred while rearranging pages');
        restoreOriginalOrder();
    }
}
});

async function restoreOriginalOrder() {
    showLoader();
    
    try {
        // Temporarily disable sortable
        if (sortable) {
            sortable.option("disabled", true);
        }

        // Clear and rebuild the canvas container
        canvasContainer.innerHTML = '';
        canvases = [];
        
        // Re-render all pages in original order
        for (let i = 0; i < allPages.length; i++) {
            const pageInfo = allPages[i];
            const pdf = pdfDocs[pageInfo.pdfIndex].pdf;
            const page = await pdf.getPage(pageInfo.pageNum);

            // Create new container and canvas
            const pageContainer = document.createElement('div');
            pageContainer.className = 'pdf-page-container';
            pageContainer.dataset.displayIndex = i;
            
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            
            const scale = window.innerWidth < 768 ? 1 : 1.5;
            const rotation = pageInfo.rotation || 0;
            const viewport = page.getViewport({ scale: scale, rotation: rotation });
            pageViewports[i] = viewport;

            canvas.width = viewport.width;
            canvas.height = viewport.height;
            canvas.dataset.displayIndex = i;
            
            pageContainer.appendChild(canvas);
            canvasContainer.appendChild(pageContainer);
            canvases[i] = canvas;

            await page.render({
                canvasContext: context,
                viewport: viewport
            }).promise;
            
            // Reattach elements
            reattachElementsToPage(i);
        }

        // Reorder thumbnails
        const thumbnails = Array.from(thumbnailContainer.children);
        thumbnailContainer.innerHTML = '';
        allPages.forEach(page => {
            const thumbnail = thumbnails.find(t => t.dataset.pageId === page.id.toString());
            if (thumbnail) {
                thumbnailContainer.appendChild(thumbnail);
            }
        });

        // Re-enable sortable
        if (sortable) {
            sortable.option("disabled", false);
        }
        
        updateThumbnailArrows();
    } catch (error) {
        console.error('Error restoring order:', error);
        showNotification('Error restoring page order');
        // Full reset if something went wrong
        if (sortable) {
            sortable.destroy();
            sortable = null;
        }
        await loadAllPages(); // Complete reload
    } finally {
        hideLoader();
    }
}



function initializeSortable() {
    if (sortable) {
        sortable.destroy();
    }

    sortable = new Sortable(thumbnailContainer, {
        animation: 150,
        ghostClass: 'sortable-ghost',
        dragClass: 'sortable-drag',
        
        onStart: function(evt) {
            evt.item.classList.add('dragging');
            originalThumbnailOrder = Array.from(thumbnailContainer.children).map(el => el.dataset.pageId);
            currentDragItemId = evt.item.dataset.pageId;
            originalIndex = evt.oldIndex;
        },
        
onEnd: async function(evt) {
    evt.item.classList.remove('dragging');

    if (evt.oldIndex === undefined || evt.newIndex === undefined || evt.oldIndex === evt.newIndex) {
        updateThumbnailArrows();
        return;
    }

    try {
        // Find the moved page by its ID
        const movedItemId = evt.item.dataset.pageId;
        const movedIndex = allPages.findIndex(p => p.id.toString() === movedItemId);
        
        if (movedIndex === -1) {
            console.error('Could not find moved page in allPages! Page ID:', movedItemId);
            await restoreOriginalOrder();
            return;
        }

        await checkUnsavedChanges("Rearranging pages", async () => {
            // Move the page object in the allPages array
            const movedItem = allPages.splice(movedIndex, 1)[0];
            allPages.splice(evt.newIndex, 0, movedItem);

            updateDisplayIndices();
            
            // Clear existing canvases and create new ones
            canvasContainer.innerHTML = '';
            canvases = [];
            
            // Re-render all pages with fresh canvases
            for (let i = 0; i < allPages.length; i++) {
                const pageInfo = allPages[i];
                const pdf = pdfDocs[pageInfo.pdfIndex].pdf;
                const page = await pdf.getPage(pageInfo.pageNum);

                // Create new container and canvas
                const pageContainer = document.createElement('div');
                pageContainer.className = 'pdf-page-container';
                pageContainer.dataset.displayIndex = i;
                
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d');
                
                const scale = window.innerWidth < 768 ? 1 : 1.5;
                const rotation = pageInfo.rotation || 0;
                const viewport = page.getViewport({ scale: scale, rotation: rotation });
                pageViewports[i] = viewport;

                canvas.width = viewport.width;
                canvas.height = viewport.height;
                canvas.dataset.displayIndex = i;
                
                pageContainer.appendChild(canvas);
                canvasContainer.appendChild(pageContainer);
                canvases[i] = canvas;

                // Render with fresh context
                await page.render({
                    canvasContext: context,
                    viewport: viewport
                }).promise;
                
                // Reattach any elements that belong to this page
                reattachElementsToPage(i);
            }
        }, () => {
            restoreOriginalOrder();
        });

        updateThumbnailArrows();
    } catch (error) {
        console.error('Error during page reordering:', error);
        showNotification('An error occurred while rearranging pages');
        restoreOriginalOrder();
    }
}
    });
}

// Call initializeSortable() when setting up your page or after loading PDFs
 }

  function reattachElementsToPage(displayIndex) {
    const pageContainer = canvasContainer.children[displayIndex];
    if (!pageContainer) return;
    
    // Find all elements for this page and reattach them
    const elementsToReattach = [
        ...textElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex),
        ...whiteoutElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex),
        ...imageElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex),
        ...drawingElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex),
        ...shapeElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex),
        ...symbolElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex)
    ];
    
    elementsToReattach.forEach(element => {
        // Remove from current parent if it exists
        if (element.parentNode) {
            element.parentNode.removeChild(element);
        }
        // Add to the new page container
        pageContainer.appendChild(element);
    });
}
function updateAllDisplayIndices() {
    // Update elements for each type
    [textElements, whiteoutElements, imageElements, drawingElements, shapeElements, symbolElements].forEach(elementArray => {
        elementArray.forEach(el => {
            const oldIndex = parseInt(el.dataset.displayIndex);
            if (oldIndex >= 0 && oldIndex < allPages.length) {
                // Find new index by matching PDF index and page number
                const pdfIndex = parseInt(el.dataset.pdfIndex || '0');
                const pageNum = parseInt(el.dataset.pageNum || '1');
                const newIndex = allPages.findIndex(p => 
                    p.pdfIndex === pdfIndex && 
                    p.pageNum === pageNum
                );
                if (newIndex !== -1) {
                    el.dataset.displayIndex = newIndex;
                    
                    // Move the element to the correct page container
                    const newPageContainer = canvasContainer.children[newIndex];
                    if (newPageContainer && !newPageContainer.contains(el)) {
                        newPageContainer.appendChild(el);
                    }
                }
            }
        });
    });
}
 

async function renderMainPages() {
    canvasContainer.innerHTML = '';
    canvases = new Array(allPages.length);
    pageViewports = new Array(allPages.length);

    for (let i = 0; i < allPages.length; i++) {
        const pageInfo = allPages[i];
        await renderPage(pageInfo.pdfIndex, pageInfo.pageNum, i, pageInfo.rotation);
    }
    
    // Reposition all elements to match new page order
    repositionAllElements();
}
async function deletePageById(pageId) {
    // Find the page by ID
    const pageIndex = allPages.findIndex(p => p.id === pageId);
    if (pageIndex !== -1) {
        await deletePage(pageIndex);
    }
}
function repositionAllElements() {
    // For each element type, move elements to their correct page containers
    [textElements, whiteoutElements, imageElements, drawingElements, shapeElements, symbolElements].forEach(elementArray => {
        elementArray.forEach(el => {
            const displayIndex = parseInt(el.dataset.displayIndex);
            if (displayIndex >= 0 && displayIndex < canvasContainer.children.length) {
                const pageContainer = canvasContainer.children[displayIndex];
                if (pageContainer && !pageContainer.contains(el)) {
                    pageContainer.appendChild(el);
                }
            }
        });
    });
}
        async function renderThumbnail(pdfIndex, pageNum, displayIndex, rotation,pageId) {
            const pdf = pdfDocs[pdfIndex].pdf;
            const page = await pdf.getPage(pageNum);
            
            const thumbnailScale = 0.2;
            const viewport = page.getViewport({ scale: thumbnailScale, rotation: rotation });
            
            const thumbnailItem = document.createElement('div');
            thumbnailItem.className = 'thumbnail-item';
            thumbnailItem.dataset.displayIndex = displayIndex;
            
            thumbnailItem.dataset.pageId = pageId; // Store the unique ID
            const canvas = document.createElement('canvas');
            canvas.className = 'thumbnail-canvas';
            const context = canvas.getContext('2d');
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            
            const pageNumber = document.createElement('div');
            pageNumber.className = 'page-number';
            pageNumber.textContent = displayIndex + 1;
            
            const actionsContainer = document.createElement('div');
            actionsContainer.className = 'thumbnail-actions';
            
            const rotateBtn = document.createElement('button');
            rotateBtn.className = 'thumbnail-btn rotate-btn';
            rotateBtn.title = 'Rotate';
            rotateBtn.innerHTML = '<i class="fas fa-redo"></i>';
    thumbnailItem.addEventListener('click', (e) => {
    // Don't process clicks on buttons inside the thumbnail
    if (!e.target.closest('.thumbnail-btn')) {
        // Select this thumbnail
        document.querySelectorAll('.thumbnail-item').forEach(item => {
            item.classList.remove('selected');
        });
        thumbnailItem.classList.add('selected');
    }
});
    // Update rotation button handler
    rotateBtn.onclick = (e) => {
        e.stopPropagation();
        rotatePage(parseInt(thumbnailItem.dataset.pageId));
    };
            
            const deleteBtn = document.createElement('button');
            deleteBtn.className = 'thumbnail-btn delete-btn';
            deleteBtn.title = 'Delete';
            deleteBtn.innerHTML = '<i class="fas fa-trash"></i>';
           deleteBtn.onclick = (e) => {
        e.stopPropagation();
        deletePageById(pageId);  // New function we'll create
    };
            
            const downloadBtn = document.createElement('button');
            downloadBtn.className = 'thumbnail-btn download-btn';
            downloadBtn.title = 'Download';
            downloadBtn.innerHTML = '<i class="fas fa-download"></i>';
            downloadBtn.onclick = (e) => {
                e.stopPropagation();
                downloadSinglePage(pageId);
            };

           
            
            actionsContainer.appendChild(rotateBtn);
            actionsContainer.appendChild(downloadBtn);
            actionsContainer.appendChild(deleteBtn);
            
            thumbnailItem.appendChild(canvas);
            thumbnailItem.appendChild(pageNumber);
            thumbnailItem.appendChild(actionsContainer);
            
            // Add drag indicator
            const dragIndicator = document.createElement('div');
            dragIndicator.className = 'drag-indicator';
            dragIndicator.innerHTML = '<i class="fas fa-arrows-alt-h"></i>';
            thumbnailItem.appendChild(dragIndicator);
            
            thumbnailContainer.appendChild(thumbnailItem);
             updateThumbnailArrows();
            
            const renderContext = {
                canvasContext: context,
                viewport: viewport
            };

            await page.render(renderContext).promise;
        }

      async function extractTextWithOCR(displayIndex) {
    try {
        showLoader();
        
        const pageInfo = allPages[displayIndex];
        const pdfDoc = pdfDocs[pageInfo.pdfIndex];
        const page = await pdfDoc.pdf.getPage(pageInfo.pageNum);
        
        // Clear any existing OCR data
        if (pageInfo.ocrData) {
            pageInfo.ocrData.forEach(ocrWord => {
                if (ocrWord.element && ocrWord.element.parentNode) {
                    ocrWord.element.parentNode.removeChild(ocrWord.element);
                }
            });
            pageInfo.ocrData = [];
        } else {
            pageInfo.ocrData = [];
        }
        
        // Get the viewport to render the page
        const viewport = page.getViewport({ scale: 1.5, rotation: pageInfo.rotation });
        
        // Create an off-screen canvas for OCR processing
        const ocrCanvas = document.createElement('canvas');
        ocrCanvas.width = viewport.width;
        ocrCanvas.height = viewport.height;
        const ocrContext = ocrCanvas.getContext('2d');
        
        // Render the page to the OCR canvas
        await page.render({
            canvasContext: ocrContext,
            viewport: viewport
        }).promise;
        
        // Use Tesseract.js for OCR
        const { createWorker } = Tesseract;
        const worker = await createWorker();
        
        try {
            await worker.loadLanguage('eng');
            await worker.initialize('eng');
            
            // Perform OCR on the canvas
            const { data: { words } } = await worker.recognize(ocrCanvas, {
                tessedit_pageseg_mode: 6 // Assume a single uniform block of text
            });
            
            // Process each word
            words.forEach(word => {
                const { bbox, text } = word;
                
                // Only process words with valid text
                if (!text || text.trim() === '') return;
                
                // Sample the background color from around the text
                const bgColor = getTextBackgroundColor1(ocrContext, bbox);
                
                // Sample the text color
                const textColor = getTextColor1(ocrContext, bbox);
                
                // Estimate font size based on bounding box height
                const fontSize = Math.max(8, bbox.y1 - bbox.y0 - 2);
                
                // Estimate font weight (bold detection)
                const isBold = isTextBold(ocrContext, bbox);
                
                // Create an invisible clickable area for each word
                const wordElement = document.createElement('div');
                wordElement.className = 'ocr-word-element';
                wordElement.dataset.text = text;
                wordElement.dataset.bbox = JSON.stringify(bbox);
                wordElement.dataset.color = textColor;
                wordElement.dataset.bgColor = bgColor;
                wordElement.dataset.fontSize = fontSize;
                wordElement.dataset.isBold = isBold;
                wordElement.dataset.displayIndex = displayIndex;
                
                // Position the element where the text was recognized
                wordElement.style.position = 'absolute';
                wordElement.style.left = `${bbox.x0}px`;
                wordElement.style.top = `${bbox.y0}px`;
                wordElement.style.width = `${bbox.x1 - bbox.x0}px`;
                wordElement.style.height = `${bbox.y1 - bbox.y0}px`;
                wordElement.style.zIndex = '5';
                wordElement.style.cursor = 'text';
                
                // Make it completely transparent but clickable
                wordElement.style.opacity = '0';
                
                // Add to the page container
                const pageContainer = canvasContainer.children[displayIndex];
                pageContainer.appendChild(wordElement);
                
                // Store reference
                pageInfo.ocrData.push({
                    element: wordElement,
                    text: text,
                    bbox: bbox,
                    color: textColor,
                    bgColor: bgColor,
                    fontSize: fontSize,
                    isBold: isBold
                });
            });
            
            showNotification('Text extracted - click on any word to edit');
            setupOCRWordClickHandlers(displayIndex);
            
        } finally {
            await worker.terminate();
        }
        
    } catch (error) {
        console.error('OCR Error:', error);
        showNotification('OCR processing failed');
        ocrMode = false;
        updateButtonStates();
    } finally {
        hideLoader();
    }
}
// Helper function to get text background color
function getTextBackgroundColor1(ctx, bbox) {
    // Sample multiple points around the text to determine background
    const samples = [
        { x: bbox.x0 - 2, y: bbox.y0 - 2 }, // top-left
        { x: bbox.x1 + 2, y: bbox.y0 - 2 }, // top-right
        { x: bbox.x0 - 2, y: bbox.y1 + 2 }, // bottom-left
        { x: bbox.x1 + 2, y: bbox.y1 + 2 }  // bottom-right
    ];
    
    let r = 0, g = 0, b = 0;
    let count = 0;
    
    samples.forEach(point => {
        if (point.x >= 0 && point.x < ctx.canvas.width && 
            point.y >= 0 && point.y < ctx.canvas.height) {
            const pixel = ctx.getImageData(point.x, point.y, 1, 1).data;
            r += pixel[0];
            g += pixel[1];
            b += pixel[2];
            count++;
        }
    });
    
    if (count > 0) {
        r = Math.round(r / count);
        g = Math.round(g / count);
        b = Math.round(b / count);
        return `rgb(${r}, ${g}, ${b})`;
    }
    
    return 'rgb(255, 255, 255)'; // default white
}

// Helper function to get text color
function getTextColor1(ctx, bbox) {
    // Sample the center of the text
    const centerX = (bbox.x0 + bbox.x1) / 2;
    const centerY = (bbox.y0 + bbox.y1) / 2;
    
    const pixel = ctx.getImageData(centerX, centerY, 1, 1).data;
    return `rgb(${pixel[0]}, ${pixel[1]}, ${pixel[2]})`;
}

// Helper function to detect bold text
function isTextBold(ctx, bbox) {
    // Simple approach: check if text is darker than surroundings
    const textPixel = ctx.getImageData((bbox.x0 + bbox.x1) / 2, (bbox.y0 + bbox.y1) / 2, 1, 1).data;
    const bgPixel = ctx.getImageData(bbox.x0 - 2, bbox.y0 - 2, 1, 1).data;
    
    const textLuminance = (0.299 * textPixel[0] + 0.587 * textPixel[1] + 0.114 * textPixel[2]) / 255;
    const bgLuminance = (0.299 * bgPixel[0] + 0.587 * bgPixel[1] + 0.114 * bgPixel[2]) / 255;
    
    // If text is significantly darker than background, consider it bold
    return (bgLuminance - textLuminance) > 0.5;
}

// Update the setupOCRWordClickHandlers function:
function setupOCRWordClickHandlers(displayIndex) {
    const pageInfo = allPages[displayIndex];
    if (!pageInfo.ocrData) return;
    
    pageInfo.ocrData.forEach(ocrWord => {
        const { element, text, bbox, color, bgColor, fontSize, isBold } = ocrWord;
        
        // Remove any existing click handler
        element.removeEventListener('click', handleOCRWordClick);
        
        // Add new click handler
        element.addEventListener('click', handleOCRWordClick);
        
        function handleOCRWordClick(e) {
            e.stopPropagation();
            
            // Remove any existing editable element
            const existingEditor = element.parentElement.querySelector('.ocr-text-editor');
            if (existingEditor) {
                existingEditor.remove();
                return;
            }
            
            // If the original color is white (#fff or rgb(255, 255, 255)), use black instead
            const finalColor = (color === '#ffffff' || color.toLowerCase() === 'white' || color === 'rgb(255, 255, 255)') 
                ? 'black' 
                : color;

            // Create an editable element for this word
            const editor = document.createElement('div');
            editor.className = 'ocr-text-editor';
            editor.contentEditable = true;
            editor.textContent = text;
            
            // Position it exactly over the clicked word
            editor.style.position = 'absolute';
            editor.style.left = `${bbox.x0}px`;
            editor.style.top = `${bbox.y0}px`;
            editor.style.minWidth = `${bbox.x1 - bbox.x0}px`;
            editor.style.minHeight = `${bbox.y1 - bbox.y0}px`;
            
            // Apply the original text styling
            editor.style.fontSize = `${fontSize}px`;
            editor.style.color = finalColor;
            editor.style.fontWeight = isBold ? 'bold' : 'normal';
            editor.style.fontFamily = 'Arial, sans-serif'; // Default to Arial
            editor.style.lineHeight = '1';
            editor.style.letterSpacing = 'normal';
            
            // Apply background color matching original
            editor.style.backgroundColor = bgColor;
            editor.style.border = '1px solid rgba(1, 121, 111, 0.5)';
            editor.style.padding = '1px';
            editor.style.zIndex = '15';
            editor.style.outline = 'none';
            
            // Add to the page container
            element.parentElement.appendChild(editor);
            
            // Focus and select all text
            editor.focus();
            document.execCommand('selectAll', false, null);
            
            // Handle when editing is done
            editor.addEventListener('blur', () => {
                // Update the OCR data with edited text
                ocrWord.text = editor.textContent;
                
                // Create a new text element with the edited content
                if (editor.textContent.trim() !== '') {
                    const newTextElement = addTextElement1(
                        displayIndex, 
                        parseFloat(editor.style.left), 
                        parseFloat(editor.style.top),
                        editor.textContent,
                        editor.style.backgroundColor // Pass the background color
                    );
                    
                    // Apply the same styling
                    newTextElement.style.fontSize = editor.style.fontSize;
                    newTextElement.style.color = editor.style.color;
                    newTextElement.style.fontWeight = editor.style.fontWeight;
                    newTextElement.style.fontFamily = editor.style.fontFamily;
                    newTextElement.style.backgroundColor = editor.style.backgroundColor;
                }
                
                editor.remove();
            });
            
            // Handle Enter key to finish editing
            editor.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    editor.blur();
                }
            });
            
            // Prevent event bubbling
            editor.addEventListener('click', (e) => {
                e.stopPropagation();
            });
        }
    });
}
  
async function renderPage(pdfIndex, pageNum, displayIndex, rotation) {
    const pdf = pdfDocs[pdfIndex].pdf;
    
    try {
        const page = await pdf.getPage(pageNum);
        const scale = window.innerWidth < 768 ? 1 : 1.5;
        const viewport = page.getViewport({ scale: scale, rotation: rotation });
        pageViewports[displayIndex] = viewport;
        
        // Create container for this page
        const pageContainer = document.createElement('div');
        pageContainer.className = 'pdf-page-container';
        pageContainer.dataset.displayIndex = displayIndex;
        pageContainer.dataset.pdfIndex = pdfIndex;
        pageContainer.dataset.pageNum = pageNum;
        pageContainer.dataset.isScanned = page.getTextContent ? 'false' : 'true'; // Mark scanned PDFs
         pageContainer.dataset.pageId = allPages[displayIndex].id;
        
        // Create canvas
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.dataset.displayIndex = displayIndex;
        
        // Create clickable area
        const clickableArea = document.createElement('div');
        clickableArea.className = 'pdf-clickable-area';
        
        pageContainer.appendChild(canvas);
        pageContainer.appendChild(clickableArea);
        
        const renderContext = {
            canvasContext: context,
            viewport: viewport
        };

        // For scanned PDFs, ensure we use the correct rendering pipeline
        await page.render(renderContext).promise;
        
        canvases[displayIndex] = canvas;
        canvasContainer.appendChild(pageContainer);
                    
                    // Handle clicks only on the PDF content area
                    clickableArea.addEventListener('click', (e) => {
                         if (e.target.classList.contains('ocr-text-element')) {
        e.target.contentEditable = true;
        e.target.focus();
        return;
    }
 // Add this first - handle symbol placement
    if (pendingSymbol) {
        // Symbol placement code here
        // In your existing click handler for PDF pages (where you have addTextElement, etc.)
// Add this condition at the beginning of the click handler:

if (pendingSymbol) {
    const pageContainer = canvasContainer.children[displayIndex];
    const canvas = canvases[displayIndex];
    const rect = canvas.getBoundingClientRect();
    
    // Calculate position relative to canvas
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    
    // Create symbol element
    const element = document.createElement('div');
    element.className = 'symbol-element';
    element.dataset.displayIndex = displayIndex;
    element.dataset.symbolType = pendingSymbol.type;
    element.textContent = pendingSymbol.character;
    element.style.left = x + 'px';
    element.style.top = y + 'px';
    element.style.fontSize = '24px';
    element.style.color = document.getElementById('fontColor').value;
    
    // Add delete button
    const deleteBtn = document.createElement('div');
    deleteBtn.className = 'delete-btn';
    deleteBtn.innerHTML = '×';
    deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteSymbolElement(element);
    });
    element.appendChild(deleteBtn);
    
    // Add resize handle
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'resize-handle';
    element.appendChild(resizeHandle);
    
    // Add event listeners
    element.addEventListener('click', (e) => {
        e.stopPropagation();
        selectElement(element);
    });
    
    // Drag functionality
// In your symbol placement code (where you create new symbols):
element.addEventListener('mousedown', (e) => {
    if (e.target === element) {
        isDragging = true;
        selectElement(element);
        
        const rect = element.getBoundingClientRect();
        dragOffsetX = e.clientX - rect.left;
        dragOffsetY = e.clientY - rect.top;
        
        e.preventDefault();
    } else if (e.target === resizeHandle) {
        isResizing = true;
        resizeStartWidth = parseInt(element.style.fontSize || '24'); // Default size
        dragOffsetX = e.clientX;
        dragOffsetY = e.clientY;
        
        e.preventDefault();
        e.stopPropagation();
    }
});
    
    pageContainer.appendChild(element);
    symbolElements.push(element);
    selectElement(element);
    saveToUndoStack('add', element, 'symbol');
    
    // Reset placement mode
    pendingSymbol = null;
    document.body.style.cursor = 'default';
    updateButtonStates();
    
    return; // Important - stop further processing of this click
}
        return; // Important to prevent other handlers
    }

                        if (addTextMode) {
                            const rect = canvas.getBoundingClientRect();
                            const x = e.clientX - rect.left;
                            const y = e.clientY - rect.top;
                            
                            addTextElement(displayIndex, x, y);
                        } else if (shapePlacementMode && currentShapeType) {
                            const rect = canvas.getBoundingClientRect();
                            const x = e.clientX - rect.left;
                            const y = e.clientY - rect.top;
                            
                            addShapeAtPosition(displayIndex, x, y, currentShapeType);
                        } else if (pendingImageFile) {
                            const rect = canvas.getBoundingClientRect();
                            const x = e.clientX - rect.left;
                            const y = e.clientY - rect.top;
                            
                            addImageElement(displayIndex, x, y, pendingImageFile);
                            pendingImageFile = null;
                            pageSelectionModal.classList.add('d-none');
                        }
                    });

                    // Handle whiteout creation
                    clickableArea.addEventListener('mousedown', (e) => {
                          if (ocrMode) return; // Skip if in OCR mode
                        if (whiteoutMode) {
                              const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    
    // First check if we're clicking on an existing whiteout
    const existingWhiteout = whiteoutElements.find(el => {
        const elRect = el.getBoundingClientRect();
        return (
            clickX >= parseInt(el.style.left) && 
            clickX <= parseInt(el.style.left) + parseInt(el.style.width) &&
            clickY >= parseInt(el.style.top) && 
            clickY <= parseInt(el.style.top) + parseInt(el.style.height)
        );
    });
    
    if (existingWhiteout) {
        // Select existing whiteout instead of creating new one
        selectElement(existingWhiteout);
        return;
    }
    
    // Otherwise proceed with creating new whiteout
    whiteoutStartX = clickX;
    whiteoutStartY = clickY;
    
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
    deleteWhiteoutElement(this.parentElement);  // 'this' is the delete button
});
                            currentWhiteoutElement.appendChild(deleteBtn);
                            
                            // Add event listeners
                            currentWhiteoutElement.addEventListener('click', (e) => {
                                e.stopPropagation();
                                selectElement(currentWhiteoutElement);
                            });
                            
                            pageContainer.appendChild(currentWhiteoutElement);
                            whiteoutElements.push(currentWhiteoutElement);
                            selectElement(currentWhiteoutElement);
                            
                            document.addEventListener('mousemove', handleWhiteoutResize);
                            document.addEventListener('mouseup', stopWhiteoutResize);
                        } else if (penMode || highlighterMode ||signatureMode) {
                            const rect = canvas.getBoundingClientRect();
                            const x = e.clientX - rect.left;
                            const y = e.clientY - rect.top;
                            
                            startDrawing(displayIndex, x, y);
                        }
                    });

                    clickableArea.addEventListener('mousemove', (e) => {
                            if (ocrMode) return; // Skip if in OCR mode
                        if ((penMode || highlighterMode ||signatureMode) && isDrawing) {
                            const rect = canvas.getBoundingClientRect();
                            const x = e.clientX - rect.left;
                            const y = e.clientY - rect.top;
                            
                            continueDrawing(x, y);
                        }
                    });

                    clickableArea.addEventListener('mouseup', () => {
                        if (penMode || highlighterMode ||signatureMode) {
                            stopDrawing();
                        }
                    });

                    clickableArea.addEventListener('mouseleave', () => {
                        if (penMode || highlighterMode||signatureMode) {
                            stopDrawing();
                        }
                    });
                  } catch (error) {
        console.error('Error rendering page:', error);
        // Fallback for scanned PDFs that fail to render
        if (pdfIndex >= 0 && pdfIndex < pdfDocs.length) {
            await renderScannedPageFallback(pdfIndex, pageNum, displayIndex, rotation);
        }
    }
        }


async function renderScannedPageFallback(pdfIndex, pageNum, displayIndex, rotation) {
    const pdf = pdfDocs[pdfIndex].pdf;
    const page = await pdf.getPage(pageNum);
    
    // Create container
    const pageContainer = document.createElement('div');
    pageContainer.className = 'pdf-page-container scanned';
    pageContainer.dataset.displayIndex = displayIndex;
    
    // Create image element instead of canvas
    const img = document.createElement('img');
    img.style.width = '100%';
    img.style.height = 'auto';
    
    // Render to temporary canvas to get image data
    const tempCanvas = document.createElement('canvas');
    const tempCtx = tempCanvas.getContext('2d');
    const viewport = page.getViewport({ scale: 1.0, rotation: rotation });
    
    tempCanvas.width = viewport.width;
    tempCanvas.height = viewport.height;
    
    await page.render({
        canvasContext: tempCtx,
        viewport: viewport
    }).promise;
    
    img.src = tempCanvas.toDataURL('image/jpeg', 0.9);
    pageContainer.appendChild(img);
    
    // Store reference differently for scanned pages
    canvases[displayIndex] = {
        element: img,
        isScanned: true,
        viewport: viewport
    };
    
    canvasContainer.appendChild(pageContainer);
    return pageContainer;
}

async function rotatePage(pageId) {
    checkUnsavedChanges("Rotating this page", async () => {
        showLoader();
        
        try {
            const pageIndex = allPages.findIndex(p => p.id === pageId);
            if (pageIndex !== -1) {
                // Calculate new rotation (current + 90° mod 360)
                const newRotation = (allPages[pageIndex].rotation + 90) % 360;
                
                // Update the rotation in the allPages array
                allPages[pageIndex].rotation = newRotation;
                
                // Get the thumbnail and main page elements
                const thumbnail = thumbnailContainer.querySelector(`[data-page-id="${pageId}"]`);
                const mainPage = canvasContainer.children[pageIndex];
                
                // Update the thumbnail rotation
                if (thumbnail) {
                    const canvas = thumbnail.querySelector('canvas');
                    if (canvas) {
                        const pageInfo = allPages[pageIndex];
                        const pdf = pdfDocs[pageInfo.pdfIndex].pdf;
                        const page = await pdf.getPage(pageInfo.pageNum);
                        
                        const thumbnailScale = 0.2;
                        const viewport = page.getViewport({ scale: thumbnailScale, rotation: newRotation });
                        
                        canvas.width = viewport.width;
                        canvas.height = viewport.height;
                        
                        const context = canvas.getContext('2d');
                        const renderContext = {
                            canvasContext: context,
                            viewport: viewport
                        };
                        
                        await page.render(renderContext).promise;
                    }
                }
                
                // Update the main page rotation
                if (mainPage) {
                    const canvas = canvases[pageIndex];
                    if (canvas) {
                        const pageInfo = allPages[pageIndex];
                        const pdf = pdfDocs[pageInfo.pdfIndex].pdf;
                        const page = await pdf.getPage(pageInfo.pageNum);
                        
                        const scale = window.innerWidth < 768 ? 1 : 1.5;
                        const viewport = page.getViewport({ scale: scale, rotation: newRotation });
                        pageViewports[pageIndex] = viewport;
                        
                        canvas.width = viewport.width;
                        canvas.height = viewport.height;
                        
                        const context = canvas.getContext('2d');
                        const renderContext = {
                            canvasContext: context,
                            viewport: viewport
                        };
                        
                        await page.render(renderContext).promise;
                        
                        // Update the position of all elements on this page
                        updateElementPositionsAfterRotation(pageIndex, newRotation);
                    }
                }
            }
        } catch (error) {
            console.error("Error rotating page:", error);
            showNotification("An error occurred while rotating the page");
        } finally {
            hideLoader();
        }
    });
}

function updateElementPositionsAfterRotation(pageIndex, newRotation) {
    // Get all elements on this page
    const elements = [
        ...textElements.filter(el => parseInt(el.dataset.displayIndex) === pageIndex),
        ...whiteoutElements.filter(el => parseInt(el.dataset.displayIndex) === pageIndex),
        ...imageElements.filter(el => parseInt(el.dataset.displayIndex) === pageIndex),
        ...drawingElements.filter(el => parseInt(el.dataset.displayIndex) === pageIndex),
        ...shapeElements.filter(el => parseInt(el.dataset.displayIndex) === pageIndex),
        ...symbolElements.filter(el => parseInt(el.dataset.displayIndex) === pageIndex)
    ];
    
    // Update each element's position based on the new rotation
    elements.forEach(element => {
        const oldLeft = parseInt(element.style.left);
        const oldTop = parseInt(element.style.top);
        const canvas = canvases[pageIndex];
        
        if (!canvas) return;
        
        // Calculate new position based on rotation
        let newLeft, newTop;
        const canvasWidth = canvas.width;
        const canvasHeight = canvas.height;
        
        switch (newRotation) {
            case 90:
                newLeft = canvasHeight - oldTop;
                newTop = oldLeft;
                break;
            case 180:
                newLeft = canvasWidth - oldLeft;
                newTop = canvasHeight - oldTop;
                break;
            case 270:
                newLeft = oldTop;
                newTop = canvasWidth - oldLeft;
                break;
            default: // 0 degrees
                newLeft = oldLeft;
                newTop = oldTop;
        }
        
        // Update element position
        element.style.left = newLeft + 'px';
        element.style.top = newTop + 'px';
        
        // For shapes and images, we might need to swap width/height
        if (element.classList.contains('shape-element')) {
            const shape = element.querySelector('div');
            if (shape && (newRotation === 90 || newRotation === 270)) {
                const tempWidth = element.style.width;
                element.style.width = element.style.height;
                element.style.height = tempWidth;
            }
        } else if (element.classList.contains('image-element')) {
            if (newRotation === 90 || newRotation === 270) {
                const tempWidth = element.style.width;
                element.style.width = element.style.height;
                element.style.height = tempWidth;
            }
        }
    });
}

async function deletePage(displayIndex) {
    checkUnsavedChanges("Deleting this page", async () => {
        showLoader();
        
        try {
            // Get the page ID before deleting
            const pageId = allPages[displayIndex].id;
            
            // Remove from data structures
            allPages.splice(displayIndex, 1);
            canvases.splice(displayIndex, 1);
            pageViewports.splice(displayIndex, 1);
            
            // Remove DOM elements
            const thumbnail = thumbnailContainer.querySelector(`[data-page-id="${pageId}"]`);
            if (thumbnail) thumbnail.remove();
            
            if (displayIndex < canvasContainer.children.length) {
                canvasContainer.children[displayIndex].remove();
            }
            
            // ✅ FIX: Remove associated elements AND update remaining elements
            removeElementsForPage(displayIndex);
            updateCanvasContainerDataAttributes();
            // ✅ FIX: Update thumbnail data-page-id attributes for remaining thumbnails
            const thumbnails = Array.from(thumbnailContainer.querySelectorAll('.thumbnail-item'));
            thumbnails.forEach((thumb, index) => {
                if (index >= displayIndex) {
                    const newPageId = allPages[index]?.id;
                    if (newPageId) {
                        thumb.dataset.pageId = newPageId.toString();
                    }
                }
            });
            
            updateThumbnailArrows();
            
            // Update UI if no pages left
            if (allPages.length === 0) {
                toolbar.classList.add('disabled');
                pdfListContainer.classList.add('d-none');
                thumbnailContainer.classList.add('d-none');
            }
        } catch (error) {
            console.error("Error deleting page:", error);
            showNotification("An error occurred while deleting the page");
        } finally {
            hideLoader();
        }
    });
}
// Add this function to update canvas container data attributes
function updateCanvasContainerDataAttributes() {
    const pageContainers = canvasContainer.querySelectorAll('.pdf-page-container');
    pageContainers.forEach((container, index) => {
        if (index < allPages.length) {
            const page = allPages[index];
            container.dataset.pageId = page.id.toString();
            container.dataset.displayIndex = index.toString();
        }
    });
}
function removeElementsForPage(displayIndex) {
    // Filter out elements for the deleted page
    const filterElements = (elements) => {
        return elements.filter(el => {
            const elDisplayIndex = parseInt(el.dataset.displayIndex);
            if (elDisplayIndex === displayIndex) {
                el.remove();
                return false;
            }
            return true;
        });
    };
    
    // Clear OCR data for the deleted page
    if (allPages[displayIndex]?.ocrData) {
        allPages[displayIndex].ocrData.forEach(ocrWord => {
            if (ocrWord.element && ocrWord.element.parentNode) {
                ocrWord.element.parentNode.removeChild(ocrWord.element);
            }
        });
        allPages[displayIndex].ocrData = [];
    }
    
    // Filter out elements for the deleted page
    textElements = filterElements(textElements);
    whiteoutElements = filterElements(whiteoutElements);
    imageElements = filterElements(imageElements);
    drawingElements = filterElements(drawingElements);
    shapeElements = filterElements(shapeElements);
    symbolElements = filterElements(symbolElements);
    watermarkElements = filterElements(watermarkElements);
    iconElements = filterElements(iconElements); // Don't forget icon elements
    
    // ✅ FIX: Update elements that were on higher-numbered pages
    const updateElements = (elements) => {
        elements.forEach(el => {
            const elDisplayIndex = parseInt(el.dataset.displayIndex);
            if (elDisplayIndex > displayIndex) {
                // Decrement the display index by 1
                const newDisplayIndex = elDisplayIndex - 1;
                el.dataset.displayIndex = newDisplayIndex.toString();
                
                // ✅ CRITICAL FIX: Also update the dataset attributes used by other functions
                el.dataset.pageId = allPages[newDisplayIndex]?.id?.toString() || '';
            }
        });
    };
    
    // Update all element arrays
    updateElements(textElements);
    updateElements(whiteoutElements);
    updateElements(imageElements);
    updateElements(drawingElements);
    updateElements(shapeElements);
    updateElements(symbolElements);
    updateElements(watermarkElements);
    updateElements(iconElements);
    
    // ✅ FIX: Also update OCR data references
    for (let i = displayIndex + 1; i < allPages.length; i++) {
        const page = allPages[i];
        if (page.ocrData) {
            page.ocrData.forEach(ocrWord => {
                if (ocrWord.element) {
                    ocrWord.element.dataset.displayIndex = (i - 1).toString();
                }
            });
        }
    }
    
    // Deselect if selected element was on this page
    if (selectedElement && parseInt(selectedElement.dataset.displayIndex) === displayIndex) {
        selectedElement = null;
        updateButtonStates();
    }
}
        function handleWhiteoutResize(e) {
    if (!currentWhiteoutElement) return;
    
    const displayIndex = parseInt(currentWhiteoutElement.dataset.displayIndex);
    const canvas = canvases[displayIndex];
    const rect = canvas.getBoundingClientRect();
    const currentX = e.clientX - rect.left;
    const currentY = e.clientY - rect.top;
    
    const width = Math.abs(currentX - whiteoutStartX);
    const height = Math.abs(currentY - whiteoutStartY);
    const left = Math.min(whiteoutStartX, currentX);
    const top = Math.min(whiteoutStartY, currentY);
    
    currentWhiteoutElement.style.left = left + 'px';
    currentWhiteoutElement.style.top = top + 'px';
    currentWhiteoutElement.style.width = width + 'px';
    currentWhiteoutElement.style.height = height + 'px';
    currentWhiteoutElement.style.pointerEvents = 'none'; // Allow clicks to pass through
}

        function stopWhiteoutResize() {
            if (currentWhiteoutElement) {
                saveToUndoStack('add', currentWhiteoutElement, 'whiteout');
                document.removeEventListener('mousemove', handleWhiteoutResize);
                document.removeEventListener('mouseup', stopWhiteoutResize);
                currentWhiteoutElement = null;
            }
        }

        function triggerImageUpload() {
            document.getElementById('imageUpload').click();
        }
// Set up modal button handlers
document.getElementById('confirmActionBtn').addEventListener('click', function() {
    clearAllChanges();
    if (pendingActionCallback) {
        pendingActionCallback();
    }
    unsavedChangesModal.hide();
});

document.getElementById('cancelActionBtn').addEventListener('click', function() {
    pendingActionCallback = null;
    unsavedChangesModal.hide();
});
        function handleImageUpload(event) {
            const file = event.target.files[0];
            if (!file) return;
            
            // Store the image file for later placement
            pendingImageFile = file;
            
            // Show page selection modal
            showPageSelectionModal();
            toggleImageSelectionMode();
            
            // Reset the input
            event.target.value = '';
        }

        function showPageSelectionModal() {
            pageSelectionGrid.innerHTML = '';
            
            // Create thumbnails for all pages
            for (let i = 0; i < allPages.length; i++) {
                const thumbnailItem = document.createElement('div');
                thumbnailItem.className = 'page-selection-thumbnail';
                thumbnailItem.dataset.pageIndex = i;
                
                // Create thumbnail canvas
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                
                // Get the page info
                const pageInfo = allPages[i];
                const pdfDoc = pdfDocs[pageInfo.pdfIndex].pdf;
                const pageNum = pageInfo.pageNum;
                
                pdfDoc.getPage(pageNum).then((page) => {
                    const scale = 0.2;
                    const viewport = page.getViewport({ scale: scale, rotation: pageInfo.rotation });
                    
                    canvas.width = viewport.width;
                    canvas.height = viewport.height;
                    
                    const renderContext = {
                        canvasContext: ctx,
                        viewport: viewport
                    };
                    
                    return page.render(renderContext).promise;
                }).then(() => {
                    // Convert canvas to image for display
                    const img = document.createElement('img');
                    img.src = canvas.toDataURL();
                    thumbnailItem.appendChild(img);
                    
                    // Add page number
                    const pageNumber = document.createElement('div');
                    pageNumber.className = 'page-selection-number';
                    pageNumber.textContent = `Page ${i + 1}`;
                    thumbnailItem.appendChild(pageNumber);
                    
                    // Add click handler
                    thumbnailItem.addEventListener('click', () => {
                        document.querySelectorAll('.page-selection-thumbnail').forEach(el => {
                            el.classList.remove('selected');
                        });
                        thumbnailItem.classList.add('selected');
                        selectedPageForImage = i;
                    });
                });
                
                pageSelectionGrid.appendChild(thumbnailItem);
            }
            
            // Show the modal
            pageSelectionModal.classList.remove('d-none');
        }

        function cancelImagePlacement() {
            pendingImageFile = null;
            selectedPageForImage = null;
            pageSelectionModal.classList.add('d-none');
        }

        function confirmPageSelection() {
            if (selectedPageForImage === null) {
                alert('Please select a page first');
                return;
            }
            
            // Hide the modal
            pageSelectionModal.classList.add('d-none');
            
            // Scroll to the selected page
            const pageContainer = canvasContainer.children[selectedPageForImage];
            pageContainer.scrollIntoView({ behavior: 'smooth', block: 'center' });
            
            // Highlight the selected page briefly
            pageContainer.style.boxShadow = '0 0 0 3px rgba(1, 121, 111, 0.5)';
            setTimeout(() => {
                pageContainer.style.boxShadow = '';
            }, 2000);
            
            // The actual image will be placed when the user clicks on the page (handled in renderPage)
        }

        function addImageElement(displayIndex, x, y, imageFile) {
            const pageContainer = canvasContainer.children[displayIndex];
            const canvas = canvases[displayIndex];
            
            const reader = new FileReader();
            reader.onload = function(e) {
                const element = document.createElement('div');
                element.className = 'image-element';
                element.dataset.displayIndex = displayIndex;
                
                const img = document.createElement('img');
                img.src = e.target.result;
                element.appendChild(img);
                
                // Set initial position and size
                element.style.left = x + 'px';
                element.style.top = y + 'px';
                element.style.width = '200px';
                
                // Add delete button
                const deleteBtn = document.createElement('div');
                deleteBtn.className = 'delete-btn';
                deleteBtn.innerHTML = '×';
                deleteBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    deleteImageElement(element);
                });
                element.appendChild(deleteBtn);
                
                // Add resize handle
                const resizeHandle = document.createElement('div');
                resizeHandle.className = 'resize-handle';
                element.appendChild(resizeHandle);
                
                // Add event listeners
                element.addEventListener('click', (e) => {
                    e.stopPropagation();
                    selectElement(element);
                });
                
                // Drag functionality
                element.addEventListener('mousedown', (e) => {
                    if (e.target === element || e.target === img) {
                        isDragging = true;
                        selectElement(element);
                        
                        const rect = element.getBoundingClientRect();
                        dragOffsetX = e.clientX - rect.left;
                        dragOffsetY = e.clientY - rect.top;
                        
                        e.preventDefault();
                    } else if (e.target === resizeHandle) {
                        isResizing = true;
                        resizeStartWidth = parseInt(element.style.width);
                        resizeStartHeight = parseInt(element.style.height);
                        const rect = element.getBoundingClientRect();
                        dragOffsetX = e.clientX;
                        dragOffsetY = e.clientY;
                        
                        e.preventDefault();
                        e.stopPropagation();
                    }
                });
                
                pageContainer.appendChild(element);
                imageElements.push(element);
                selectElement(element);
                saveToUndoStack('add', element, 'image');
            };
            reader.readAsDataURL(imageFile);
        }

        // Add shape to the PDF at a specific position
        function addShapeAtPosition(displayIndex, x, y, shapeType) {
            const pageContainer = canvasContainer.children[displayIndex];
            const canvas = canvases[displayIndex];
            
            const element = document.createElement('div');
            element.className = 'shape-element';
            element.dataset.displayIndex = displayIndex;
            
            // Create the shape inside the element
            const shape = document.createElement('div');
            shape.className = `${shapeType}-shape`;
            shape.style.color = document.getElementById('fontColor').value;
            element.appendChild(shape);
            
            // Set initial position and size
            element.style.left = x + 'px';
            element.style.top = y + 'px';
             element.style.zIndex = '18';
            // Adjust default size based on shape type
            if (shapeType === 'arrow') {
                element.style.width = '100px';
                element.style.height = '30px';
            } else if (shapeType === 'circle') {
                element.style.width = '50px';
                element.style.height = '50px';
            } else if (shapeType === 'rectangle') {
                element.style.width = '80px';
                element.style.height = '50px';
            } else if (shapeType === 'line') {
                element.style.width = '100px';
                element.style.height = '2px';
            }
            
            // Add delete button
            const deleteBtn = document.createElement('div');
            deleteBtn.className = 'delete-btn';
            deleteBtn.innerHTML = '×';
            deleteBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                deleteShapeElement(element);
            });
            element.appendChild(deleteBtn);
            
            // Add resize handle
            const resizeHandle = document.createElement('div');
            resizeHandle.className = 'resize-handle';
            element.appendChild(resizeHandle);
            
            // Add event listeners
            element.addEventListener('click', (e) => {
                e.stopPropagation();
                selectElement(element);
            });
            
            // Drag functionality
            element.addEventListener('mousedown', (e) => {
                if (e.target === element || e.target === shape) {
                    isDragging = true;
                    selectElement(element);
                    
                    const rect = element.getBoundingClientRect();
                    dragOffsetX = e.clientX - rect.left;
                    dragOffsetY = e.clientY - rect.top;
                    
                    e.preventDefault();
                } else if (e.target === resizeHandle) {
                    isResizing = true;
                    resizeStartWidth = parseInt(element.style.width);
                    resizeStartHeight = parseInt(element.style.height);
                    const rect = element.getBoundingClientRect();
                    dragOffsetX = e.clientX;
                    dragOffsetY = e.clientY;
                    
                    e.preventDefault();
                    e.stopPropagation();
                }
            });
            
            pageContainer.appendChild(element);
            shapeElements.push(element);
            selectElement(element);
            saveToUndoStack('add', element, 'shape');
            
            // Exit shape placement mode after adding one shape
            shapePlacementMode = false;
            currentShapeType = null;
            updateButtonStates();
        }

        // Add shape to the PDF
        function addShape(shapeType) {
            if (canvases.length === 0) return;
            
            // Enable shape placement mode
            shapePlacementMode = true;
            currentShapeType = shapeType;
            
            // Disable other modes
            addTextMode = false;
            whiteoutMode = false;
            penMode = false;
            highlighterMode = false;
            
            updateButtonStates();
            
            // Change cursor to crosshair
            document.body.style.cursor = 'crosshair';
        }

        function deleteShapeElement(element) {
            const index = shapeElements.indexOf(element);
            if (index !== -1) {
                shapeElements.splice(index, 1);
                saveToUndoStack('delete', element, 'shape');
                element.remove();
                
                if (selectedElement === element) {
                    selectedElement = null;
                    updateButtonStates();
                }
            }
        }

function toggleAddTextMode() {
     if (isTouchDevice()) {
      showTouchPopup();
      return;
    }
    addTextMode = !addTextMode;
    if (addTextMode) {
        whiteoutMode = false;
        signatureMode = false;
        penMode = false;
        highlighterMode = false;
        shapePlacementMode = false;
        currentShapeType = null;
    }
    updateButtonStates();
}

        function toggleWhiteoutMode() {
            whiteoutMode = !whiteoutMode;
            if (whiteoutMode) {
                addTextMode = false;
                signatureMode=false;
                penMode = false;
                highlighterMode = false;
                shapePlacementMode = false;
                currentShapeType = null;
            }
            updateButtonStates();
        }

        function togglePenMode() {
            penMode = !penMode;
            if (penMode) {
                highlighterMode = false;
                addTextMode = false;
                whiteoutMode = false;
                shapePlacementMode = false;
                currentShapeType = null;
                signatureMode=false;
            }
            updateButtonStates();
        }
        function toggleSignatureMode() {
            signatureMode = !signatureMode;
            if (signatureMode) {
                
                penMode = false;
                highlighterMode = false;
                addTextMode = false;
                whiteoutMode = false;
                shapePlacementMode = false;
                currentShapeType = null;
            }
            updateButtonStates();
        }
        
function toggleImageSelectionMode() {
    // First deselect all other modes
    addTextMode = false;
    whiteoutMode = false;
    penMode = false;
    signatureMode = false;
    highlighterMode = false;
    shapePlacementMode = false;
    currentShapeType = null;
    
    // Reset cursor
    document.body.style.cursor = 'default';
    
    // Trigger file selection dialog
    document.getElementById('imageFileInput').click();
    
    // Note: We don't set an "imageMode" because it's a one-time action
    updateButtonStates();
}
      // Replace the toggleHighlighterMode function (around line 1500) with:
// Update the toggleHighlighterMode function:
function toggleHighlighterMode() {
    highlighterMode = !highlighterMode;
    if (highlighterMode) {
        penMode = false;
        signatureMode=false;
        document.getElementById('fontColor').value = '#FFFF00';
        document.getElementById('drawingSize').value = '10';
    }
    updateButtonStates();
}

function startDrawing(displayIndex, x, y) {
       isDrawing = true;
    drawingStartX = x;
    drawingStartY = y;
    
    const pageContainer = canvasContainer.children[displayIndex];
    const canvas = canvases[displayIndex];
    
    // Create drawing canvas
    currentDrawingElement = document.createElement('canvas');
    currentDrawingElement.className = 'drawing-element';
    currentDrawingElement.dataset.displayIndex = displayIndex;
    
    // Set canvas dimensions to match page
    currentDrawingElement.width = canvas.width;
    currentDrawingElement.height = canvas.height;
    
    // Position absolutely over the PDF page
    currentDrawingElement.style.position = 'absolute';
    currentDrawingElement.style.left = '0';
    currentDrawingElement.style.top = '0';
    currentDrawingElement.style.pointerEvents = 'none';
    
    // Get drawing context
    const ctx = currentDrawingElement.getContext('2d');
    
    // Configure drawing properties based on tool
    if (highlighterMode) {
        // Use the selected color from toolbar, default to yellow if not set
        const selectedColor = document.getElementById('fontColor').value;
        const highlightColor = selectedColor === '#000000' ? '#FFFF00' : selectedColor;
        
        // Convert hex to rgba with opacity
        const r = parseInt(highlightColor.slice(1, 3), 16);
        const g = parseInt(highlightColor.slice(3, 5), 16);
        const b = parseInt(highlightColor.slice(5, 7), 16);
        
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.5)`;
        ctx.lineWidth = parseInt(document.getElementById('drawingSize').value) * 2;
        ctx.globalCompositeOperation = 'multiply';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        currentDrawingElement.classList.add('highlighter');
    } else {
        // Regular pen settings
        ctx.strokeStyle = document.getElementById('fontColor').value;
        ctx.lineWidth = parseInt(document.getElementById('drawingSize').value);
        ctx.globalCompositeOperation = 'source-over';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
    }
    
    // Add delete button (visible when selected)
    const deleteBtn = document.createElement('div');
    deleteBtn.className = 'delete-btn';
    deleteBtn.innerHTML = '×';
    deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteDrawingElement(currentDrawingElement);
    });
    currentDrawingElement.appendChild(deleteBtn);
    
    // Add selection handler
    currentDrawingElement.addEventListener('click', (e) => {
        e.stopPropagation();
        selectElement(currentDrawingElement);
    });
    
    // Start drawing path
    ctx.beginPath();
    ctx.moveTo(
        x * (currentDrawingElement.width / pageContainer.offsetWidth),
        y * (currentDrawingElement.height / pageContainer.offsetHeight)
    );
    
    // Add to DOM and elements array
    pageContainer.appendChild(currentDrawingElement);
    drawingElements.push(currentDrawingElement);
    selectElement(currentDrawingElement);
    
    // Store initial settings for undo/redo
    saveToUndoStack('add', currentDrawingElement, 'drawing');
}
function processDrawingForExport(element) {
    const canvas = document.createElement('canvas');
    canvas.width = element.width;
    canvas.height = element.height;
    const ctx = canvas.getContext('2d');
    
    if (element.classList.contains('highlighter')) {
        // Get the actual drawn color from the canvas
        const pixelData = element.getContext('2d').getImageData(0, 0, 1, 1).data;
        const r = pixelData[0];
        const g = pixelData[1];
        const b = pixelData[2];
        
        // Create highlight with the same color
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.5)`;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        
        // Use original drawing as mask
        ctx.globalCompositeOperation = 'destination-in';
        ctx.drawImage(element, 0, 0);
        
        // Apply multiply blend mode
        ctx.globalCompositeOperation = 'multiply';
    } else {
        // Regular pen drawing
        ctx.drawImage(element, 0, 0);
    }
    
    return canvas;
}
        function continueDrawing(x, y) {
            if (!isDrawing || !currentDrawingElement) return;
            
            const ctx = currentDrawingElement.getContext('2d');
            ctx.lineTo(x, y);
            ctx.stroke();
        }

        function stopDrawing() {
            if (isDrawing && currentDrawingElement) {
                saveToUndoStack('add', currentDrawingElement, 'drawing');
                isDrawing = false;
                currentDrawingElement = null;
            }
        }

        function deleteDrawingElement(element) {
            const index = drawingElements.indexOf(element);
            if (index !== -1) {
                drawingElements.splice(index, 1);
                saveToUndoStack('delete', element, 'drawing');
                element.remove();
                
                if (selectedElement === element) {
                    selectedElement = null;
                    updateButtonStates();
                }
            }
        }

   function updateButtonStates() {
    // Update OCR button state
    const ocrBtn = document.getElementById('ocrBtn');
    if (ocrBtn) {
        ocrBtn.classList.toggle('active', ocrMode);
    }
    
    // Update other button states as before
    document.getElementById('addTextBtn').classList.toggle('active', addTextMode);
    document.getElementById('whiteoutBtn').classList.toggle('active', whiteoutMode);
    document.getElementById('penBtn').classList.toggle('active', penMode);
    document.getElementById('signatureBtn').classList.toggle('active', signatureMode);
    document.getElementById('highlighterBtn').classList.toggle('active', highlighterMode);
    
    // Update undo/redo buttons
    document.querySelector('.toolbar-btn[title="Undo"]').disabled = undoStack.length === 0;
    document.querySelector('.toolbar-btn[title="Redo"]').disabled = redoStack.length === 0;
    
    // Update delete button
    document.querySelector('.toolbar-btn[title="Delete"]').disabled = selectedElement === null;
    
    // Update text formatting buttons if a text element is selected
    const isTextSelected = selectedElement && selectedElement.classList.contains('text-element');
    document.getElementById('boldBtn').disabled = !isTextSelected;
    document.getElementById('italicBtn').disabled = !isTextSelected;
    
    if (isTextSelected) {
        const style = window.getComputedStyle(selectedElement);
        currentBold = style.fontWeight === 'bold';
        currentItalic = style.fontStyle === 'italic';
        
        document.getElementById('boldBtn').classList.toggle('active', currentBold);
        document.getElementById('italicBtn').classList.toggle('active', currentItalic);
    }
}
     
function addTextElement1(displayIndex, x, y, text = 'Double click to edit', bgColor = 'transparent') {
    const pageContainer = canvasContainer.children[displayIndex];
    
    const element = document.createElement('div');
    element.className = 'text-element';
    element.dataset.displayIndex = displayIndex;
    element.contentEditable = true;
    
    // Set initial styles from panel
    element.style.fontSize = document.getElementById('textFontSize').value + 'px';
    element.style.fontFamily = document.getElementById('textFontFamily').value;
    element.style.color = document.getElementById('textFontColor').value;
    element.style.fontWeight = textPanelBold ? 'bold' : 'normal';
    element.style.fontStyle = textPanelItalic ? 'italic' : 'normal';
    element.style.left = x + 'px';
    element.style.top = y + 'px';
    element.style.backgroundColor = bgColor;
    
    // Add these styles to reduce space around text
    element.style.lineHeight = '1'; // Tight line height
    element.style.padding = '0'; // Remove any padding
    element.style.margin = '0'; // Remove any margin
    element.style.borderTop = '1px solid #000'; // Top border
    element.style.borderBottom = '1px solid #000'; // Bottom border
    element.style.display = 'inline-block'; // Better for tight wrapping
    
    element.textContent = text;
    
    // Add delete button
    const deleteBtn = document.createElement('div');
    deleteBtn.className = 'delete-btn';
    deleteBtn.innerHTML = '×';
    deleteBtn.contentEditable = false; 
    deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteTextElement(element);
        hideTextPropertiesPanel();
    });
    element.appendChild(deleteBtn);
    
    // Add event listeners
    element.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        element.focus();
    });
    
    element.addEventListener('click', (e) => {
        e.stopPropagation();
        selectElement(element);
        showTextPropertiesPanel(element);
    });
    
    element.addEventListener('blur', () => {
        saveToUndoStack('modify', element);
    });
    
    // Drag functionality
    element.addEventListener('mousedown', (e) => {
        if (e.target === element) {
            isDragging = true;
            selectElement(element);
            showTextPropertiesPanel(element);
            
            const rect = element.getBoundingClientRect();
            dragOffsetX = e.clientX - rect.left;
            dragOffsetY = e.clientY - rect.top;
            
            e.preventDefault();
        }
    });
    
    pageContainer.appendChild(element);
    textElements.push(element);
    selectElement(element);
    showTextPropertiesPanel(element);
    saveToUndoStack('add', element);
    
    return element;
}
function addTextElement(displayIndex, x, y, text = 'Double click to edit', bgColor = 'transparent') {
    const pageContainer = canvasContainer.children[displayIndex];
    
    const element = document.createElement('div');
    element.className = 'text-element';
    element.dataset.displayIndex = displayIndex;
    element.contentEditable = true;
    
    // Set initial styles from panel
    element.style.fontSize = document.getElementById('textFontSize').value + 'px';
    element.style.fontFamily = document.getElementById('textFontFamily').value;
    element.style.color = document.getElementById('textFontColor').value;
    element.style.fontWeight = textPanelBold ? 'bold' : 'normal';
    element.style.fontStyle = textPanelItalic ? 'italic' : 'normal';
    element.style.left = x + 'px';
    element.style.top = y + 'px';
    element.style.backgroundColor = bgColor;
    
    // Add these styles to reduce space around text
    element.style.lineHeight = '1'; // Tight line height
    element.style.padding = '0'; // Remove any padding
    element.style.margin = '0'; // Remove any margin
    element.style.display = 'inline-block'; // Better for tight wrapping
    
    element.textContent = text;
    
    // Add delete button
    const deleteBtn = document.createElement('div');
    deleteBtn.className = 'delete-btn';
    deleteBtn.innerHTML = '×';
    deleteBtn.contentEditable = false; 
    deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteTextElement(element);
        hideTextPropertiesPanel();
    });
    element.appendChild(deleteBtn);
    
    // Add event listeners
    element.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        element.focus();
    });
    
    element.addEventListener('click', (e) => {
        e.stopPropagation();
        selectElement(element);
        showTextPropertiesPanel(element);
    });
    
    element.addEventListener('blur', () => {
        saveToUndoStack('modify', element);
    });
    
    // Drag functionality
    element.addEventListener('mousedown', (e) => {
        if (e.target === element) {
            isDragging = true;
            selectElement(element);
            showTextPropertiesPanel(element);
            
            const rect = element.getBoundingClientRect();
            dragOffsetX = e.clientX - rect.left;
            dragOffsetY = e.clientY - rect.top;
            
            e.preventDefault();
        }
    });
    
    pageContainer.appendChild(element);
    textElements.push(element);
    selectElement(element);
    showTextPropertiesPanel(element);
    saveToUndoStack('add', element);
    
    return element;
}


// Add these new functions
function showTextPropertiesPanel(element) {
    const panel = document.getElementById('textPropertiesPanel');
    
    // Remove d-none class first to make panel visible
    panel.classList.remove('d-none');
    
    // Get the position of the text element relative to the page container
    const pageContainer = element.parentNode;
    const elementRect = element.getBoundingClientRect();
    const containerRect = canvasContainer.getBoundingClientRect();
    
    // Calculate position relative to the canvas container
    const x = elementRect.left - containerRect.left;
    let y = elementRect.top - containerRect.top - panel.offsetHeight - 5; // 5px gap above
    
    // Ensure panel stays within the canvas container
    if (y < 0) {
        y = elementRect.bottom - containerRect.top + 5; // Show below if no space above
    }
    
    // Ensure panel stays within viewport horizontally
    const maxX = containerRect.width - panel.offsetWidth;
    const adjustedX = Math.max(0, Math.min(x, maxX));
    
    // Position the panel
    panel.style.left = adjustedX + 'px';
    panel.style.top = y + 'px';
    panel.style.position = 'absolute';
    panel.style.zIndex = '100'; // Ensure it's above other elements
    
    // Update panel controls to match element styles
    document.getElementById('textFontSize').value = parseInt(element.style.fontSize || '12');
    document.getElementById('textFontFamily').value = element.style.fontFamily || 'Arial';
    document.getElementById('textFontColor').value = rgbToHex(element.style.color || '#000000');
    
    textPanelBold = element.style.fontWeight === 'bold';
    textPanelItalic = element.style.fontStyle === 'italic';
    
    updateTextPanelButtonStates();
    
    // Append the panel to the canvas container if it's not already there
    if (panel.parentNode !== canvasContainer) {
        canvasContainer.appendChild(panel);
    }
}

function hideTextPropertiesPanel() {
    const panel = document.getElementById('textPropertiesPanel');
    panel.classList.add('d-none');
}

function updateTextPanelButtonStates() {
    document.getElementById('textBoldBtn').classList.toggle('active', textPanelBold);
    document.getElementById('textItalicBtn').classList.toggle('active', textPanelItalic);
}

// Add event listeners for text panel controls
document.getElementById('textFontSize').addEventListener('change', function() {
    if (selectedElement && selectedElement.classList.contains('text-element')) {
        selectedElement.style.fontSize = this.value + 'px';
        saveToUndoStack('modify', selectedElement);
    }
});

document.getElementById('textFontFamily').addEventListener('change', function() {
    if (selectedElement && selectedElement.classList.contains('text-element')) {
        selectedElement.style.fontFamily = this.value;
        saveToUndoStack('modify', selectedElement);
    }
});

document.getElementById('textFontColor').addEventListener('change', function() {
    // If a text element is selected, update it
    if (selectedElement && selectedElement.classList.contains('text-element')) {
        selectedElement.style.color = this.value;
        saveToUndoStack('modify', selectedElement);
    }
    // The color will now be used for new text elements even when nothing is selected
});

document.getElementById('textBoldBtn').addEventListener('click', function() {
    textPanelBold = !textPanelBold;
    if (selectedElement && selectedElement.classList.contains('text-element')) {
        selectedElement.style.fontWeight = textPanelBold ? 'bold' : 'normal';
        saveToUndoStack('modify', selectedElement);
    }
    updateTextPanelButtonStates();
});

document.getElementById('textItalicBtn').addEventListener('click', function() {
    textPanelItalic = !textPanelItalic;
    if (selectedElement && selectedElement.classList.contains('text-element')) {
        selectedElement.style.fontStyle = textPanelItalic ? 'italic' : 'normal';
        saveToUndoStack('modify', selectedElement);
    }
    updateTextPanelButtonStates();
});

        // Select element
function selectElement(element) {
    if (selectedElement) {
        selectedElement.classList.remove('selected');
        // Hide panel when deselecting
        hideTextPropertiesPanel();
    }
    
    selectedElement = element;
    if (element) {
        element.classList.add('selected');
        
        // Show panel for text elements
        if (element.classList.contains('text-element')) {
            showTextPropertiesPanel(element);
        } else {
            hideTextPropertiesPanel();
        }
    }
    
    updateButtonStates();
}
// Add this to your document click handler
document.addEventListener('click', function(e) {
    const textPanel = document.getElementById('textPropertiesPanel');
    
    // Only proceed if textPanel exists
    if (textPanel) {
        const isClickInsideTextPanel = textPanel.contains(e.target);
        const isClickOnTextElement = e.target.classList.contains('text-element');
        
        if (!isClickInsideTextPanel && !isClickOnTextElement && selectedElement && 
            selectedElement.classList.contains('text-element')) {
            hideTextPropertiesPanel();
        }
    }
    
    // Handle dropdown closing
    const dropdown = document.getElementById('pageSizeDropdown');
    if (dropdown && !e.target.closest('#addPageBtn') && !e.target.closest('#pageSizeDropdown') && dropdown.style.display === 'block') {
        dropdown.style.display = 'none';
    }
});

        // Update selected text with toolbar settings
        function updateSelectedText() {
            if (selectedElement && selectedElement.classList.contains('text-element')) {
                selectedElement.style.fontSize = document.getElementById('fontSize').value + 'px';
                selectedElement.style.fontFamily = document.getElementById('fontFamily').value;
                selectedElement.style.color = document.getElementById('fontColor').value;
                selectedElement.style.fontWeight = currentBold ? 'bold' : 'normal';
                selectedElement.style.fontStyle = currentItalic ? 'italic' : 'normal';
                saveToUndoStack('modify', selectedElement);
                updateButtonStates();
            } else if (selectedElement && selectedElement.classList.contains('shape-element')) {
                const shape = selectedElement.querySelector('div');
                shape.style.color = document.getElementById('fontColor').value;
                saveToUndoStack('modify', selectedElement, 'shape');
            }
        }

        function toggleBold() {
            currentBold = !currentBold;
            if (selectedElement && selectedElement.classList.contains('text-element')) {
                selectedElement.style.fontWeight = currentBold ? 'bold' : 'normal';
                saveToUndoStack('modify', selectedElement);
                updateButtonStates();
            }
        }

        function toggleItalic() {
            currentItalic = !currentItalic;
            if (selectedElement && selectedElement.classList.contains('text-element')) {
                selectedElement.style.fontStyle = currentItalic ? 'italic' : 'normal';
                saveToUndoStack('modify', selectedElement);
                updateButtonStates();
            }
        }

        // Handle dragging and resizing
        document.addEventListener('mousemove', (e) => {
            if (isDragging && selectedElement) {
                const pageContainer = selectedElement.parentNode;
                const canvas = pageContainer.querySelector('canvas');
                const rect = canvas.getBoundingClientRect();
                
                let x = e.clientX - rect.left - dragOffsetX;
                let y = e.clientY - rect.top - dragOffsetY;
                
                // Constrain to canvas bounds
                const elementWidth = selectedElement.offsetWidth;
                const elementHeight = selectedElement.offsetHeight;
                
                x = Math.max(0, Math.min(x, canvas.width - elementWidth));
                y = Math.max(0, Math.min(y, canvas.height - elementHeight));
                
                selectedElement.style.left = x + 'px';
                selectedElement.style.top = y + 'px';
            } else if (isResizing && selectedElement && 
              (selectedElement.classList.contains('image-element') || 
               selectedElement.classList.contains('shape-element') ||
               selectedElement.classList.contains('icon-element'))) {
        const dx = e.clientX - dragOffsetX;
        const dy = e.clientY - dragOffsetY;
        
        const newWidth = Math.max(20, resizeStartWidth + dx);
        const newHeight = Math.max(20, resizeStartHeight + dy);
        
        selectedElement.style.width = newWidth + 'px';
        selectedElement.style.height = newHeight + 'px';
        
        // Update font size proportionally for icons
        if (selectedElement.classList.contains('icon-element')) {
            const icon = selectedElement.querySelector('i');
            const baseSize = 24; // Original font size
            const scale = newWidth / 40; // 40 is original width
            icon.style.fontSize = (baseSize * scale) + 'px';
        }
    } else if  (isResizing && selectedElement && selectedElement.classList.contains('symbol-element')) {
        const dx = e.clientX - dragOffsetX;
        const newSize = Math.max(12, resizeStartWidth + dx * 0.5); // Adjust sensitivity
        
        selectedElement.style.fontSize = newSize + 'px';
        e.preventDefault();
    }else if (isDragging && selectedElement && selectedElement.classList.contains('text-element')) {
    showTextPropertiesPanel(selectedElement);
}
        });

     document.addEventListener('mouseup', () => {
    if (isDragging || isResizing) {
        if (selectedElement) {
            let type;
            if (selectedElement.classList.contains('image-element')) {
                type = 'image';
            } else if (selectedElement.classList.contains('shape-element')) {
                type = 'shape';
            } else if (selectedElement.classList.contains('icon-element')) {
                type = 'icon';
            } else {
                type = 'text'; // default
            }
            saveToUndoStack('modify', selectedElement, type);
        }
        isDragging = false;
        isResizing = false;
    }
});
        // Undo/redo functionality
 function saveToUndoStack(action, element, type = 'text') {
    if (!element) element = selectedElement;
    if (!element) return;
    
    // Add icon to the supported types
     const validTypes = ['text', 'whiteout', 'image', 'drawing', 'shape', 'icon', 'watermark'];
    if (!validTypes.includes(type)) {
        console.error('Invalid element type:', type);
        return;
    }
    
    const state = getElementState(element, type);
    
    if (action === 'add') {
        undoStack.push({
            action: 'add',
            element: element,
            state: state,
            type: type
        });
    } else if (action === 'modify') {
        // Only push to stack if there's a change
        if (undoStack.length === 0 || 
            undoStack[undoStack.length-1].action !== 'modify' ||
            JSON.stringify(undoStack[undoStack.length-1].state) !== JSON.stringify(state)) {
            undoStack.push({
                action: 'modify',
                element: element,
                state: state,
                type: type
            });
        }
    } else if (action === 'delete') {
        undoStack.push({
            action: 'delete',
            element: element,
            state: state,
            type: type
        });
    }
    
    redoStack = [];
    hasUnsavedChanges = true;
}

        function getElementState(element, type = 'text') {
           if (type === 'whiteout') {
                return {
                    style: {
                        left: element.style.left,
                        top: element.style.top,
                        width: element.style.width,
                        height: element.style.height
                    },
                    displayIndex: parseInt(element.dataset.displayIndex)
                };
            } else if (type === 'image') {
                return {
                    src: element.querySelector('img').src,
                    style: {
                        left: element.style.left,
                        top: element.style.top,
                        width: element.style.width,
                        height: element.style.height
                    },
                    displayIndex: parseInt(element.dataset.displayIndex)
                };
            } else if (type === 'drawing') {
                return {
                    imageData: element.toDataURL(),
                    displayIndex: parseInt(element.dataset.displayIndex),
                    style: {
                        left: element.style.left,
                        top: element.style.top,
                        width: element.style.width,
                        height: element.style.height
                    }
                };
            } else if (type === 'shape') {
                const shape = element.querySelector('div');
                return {
                    shapeType: shape.className.replace('-shape', ''),
                    style: {
                        left: element.style.left,
                        top: element.style.top,
                        width: element.style.width,
                        height: element.style.height,
                        color: shape.style.color
                    },
                    displayIndex: parseInt(element.dataset.displayIndex)
                };
            } else {
                return {
                    text: element.textContent,
                    style: {
                        fontSize: element.style.fontSize,
                        fontFamily: element.style.fontFamily,
                        color: element.style.color,
                        fontWeight: element.style.fontWeight,
                        fontStyle: element.style.fontStyle,
                        left: element.style.left,
                        top: element.style.top
                    },
                    displayIndex: parseInt(element.dataset.displayIndex)
                };
            }
        }

        function setElementState(element, state, type = 'text') {
              if (type === 'whiteout') {
                element.style.left = state.style.left;
                element.style.top = state.style.top;
                element.style.width = state.style.width;
                element.style.height = state.style.height;
                element.dataset.displayIndex = state.displayIndex;
            } else if (type === 'image') {
                element.style.left = state.style.left;
                element.style.top = state.style.top;
                element.style.width = state.style.width;
                element.style.height = state.style.height;
                element.dataset.displayIndex = state.displayIndex;
                if (!element.querySelector('img')) {
                    const img = document.createElement('img');
                    img.src = state.src;
                    element.prepend(img);
                }
            } else if (type === 'drawing') {
                element.style.left = state.style.left;
                element.style.top = state.style.top;
                element.style.width = state.style.width;
                element.style.height = state.style.height;
                element.dataset.displayIndex = state.displayIndex;
                
                const img = new Image();
                img.onload = function() {
                    const ctx = element.getContext('2d');
                    ctx.drawImage(img, 0, 0);
                };
                img.src = state.imageData;
            } // In your setElementState function, add symbol case
else if (type === 'symbol') {
    element.dataset.symbolType = state.symbolType;
    element.textContent = state.character;
    element.style.left = state.style.left;
    element.style.top = state.style.top;
    element.style.fontSize = state.style.fontSize;
    element.style.color = state.style.color || 'black';
    element.dataset.displayIndex = state.displayIndex;
    
    // Re-add delete button and resize handle if needed
    if (!element.querySelector('.delete-btn')) {
        const deleteBtn = document.createElement('div');
        deleteBtn.className = 'delete-btn';
        deleteBtn.innerHTML = '×';
        deleteBtn.addEventListener('click', (e) => {
            
            e.stopPropagation();
            deleteSymbolElement(element);
        });
        element.appendChild(deleteBtn);
    }
    
    if (!element.querySelector('.resize-handle')) {
        const resizeHandle = document.createElement('div');
        resizeHandle.className = 'resize-handle';
        element.appendChild(resizeHandle);
    }
}
            else if (type === 'shape') {
                element.style.left = state.style.left;
                element.style.top = state.style.top;
                element.style.width = state.style.width;
                element.style.height = state.style.height;
                element.dataset.displayIndex = state.displayIndex;
                
                // Recreate the shape if needed
                if (!element.querySelector('div')) {
                    const shape = document.createElement('div');
                    shape.className = `${state.shapeType}-shape`;
                    shape.style.color = state.style.color;
                    element.innerHTML = '';
                    element.appendChild(shape);
                } else {
                    const shape = element.querySelector('div');
                    shape.style.color = state.style.color;
                }
                
                // Re-add delete button and resize handle if needed
                if (!element.querySelector('.delete-btn')) {
                    const deleteBtn = document.createElement('div');
                    deleteBtn.className = 'delete-btn';
                    deleteBtn.innerHTML = '×';
                    deleteBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (type === 'shape') {
                            deleteShapeElement(element);
                        }
                    });
                    element.appendChild(deleteBtn);
                }
                
                if (!element.querySelector('.resize-handle')) {
                    const resizeHandle = document.createElement('div');
                    resizeHandle.className = 'resize-handle';
                    element.appendChild(resizeHandle);
                }
            } else {
                element.textContent = state.text;
                element.style.fontSize = state.style.fontSize;
                element.style.fontFamily = state.style.fontFamily;
                element.style.color = state.style.color;
                element.style.fontWeight = state.style.fontWeight;
                element.style.fontStyle = state.style.fontStyle;
                element.style.left = state.style.left;
                element.style.top = state.style.top;
                element.dataset.displayIndex = state.displayIndex;
            }
        }
// Add this function to update thumbnail arrows
//  function setElementState(element, state, type = 'text') {
//     if (type === 'whiteout') {
//         element.style.left = state.style.left;
//         element.style.top = state.style.top;
//         element.style.width = state.style.width;
//         element.style.height = state.style.height;
//         element.dataset.displayIndex = state.displayIndex;
//     } else if (type === 'image') {
//         element.style.left = state.style.left;
//         element.style.top = state.style.top;
//         element.style.width = state.style.width;
//         element.style.height = state.style.height;
//         element.dataset.displayIndex = state.displayIndex;
//         if (!element.querySelector('img')) {
//             const img = document.createElement('img');
//             img.src = state.src;
//             element.prepend(img);
//         }
//     } else if (type === 'drawing') {
//         element.style.left = state.style.left;
//         element.style.top = state.style.top;
//         element.style.width = state.style.width;
//         element.style.height = state.style.height;
//         element.dataset.displayIndex = state.displayIndex;
        
//         const img = new Image();
//         img.onload = function() {
//             const ctx = element.getContext('2d');
//             ctx.drawImage(img, 0, 0);
//         };
//         img.src = state.imageData;
//     } else if (type === 'shape') {
//         element.style.left = state.style.left;
//         element.style.top = state.style.top;
//         element.style.width = state.style.width;
//         element.style.height = state.style.height;
//         element.dataset.displayIndex = state.displayIndex;
        
//         // Recreate the shape if needed
//         if (!element.querySelector('div')) {
//             const shape = document.createElement('div');
//             shape.className = `${state.shapeType}-shape`;
//             shape.style.color = state.style.color;
//             element.innerHTML = '';
//             element.appendChild(shape);
//         } else {
//             const shape = element.querySelector('div');
//             shape.style.color = state.style.color;
//         }
        
//         // Re-add delete button and resize handle if needed
//         if (!element.querySelector('.delete-btn')) {
//             const deleteBtn = document.createElement('div');
//             deleteBtn.className = 'delete-btn';
//             deleteBtn.innerHTML = '×';
//             deleteBtn.addEventListener('click', (e) => {
//                 e.stopPropagation();
//                 if (type === 'shape') {
//                     deleteShapeElement(element);
//                 }
//             });
//             element.appendChild(deleteBtn);
//         }
        
//         if (!element.querySelector('.resize-handle')) {
//             const resizeHandle = document.createElement('div');
//             resizeHandle.className = 'resize-handle';
//             element.appendChild(resizeHandle);
//         }
//     } else if (type === 'icon') {
//         element.style.left = state.style.left;
//         element.style.top = state.style.top;
//         element.style.width = state.style.width;
//         element.style.height = state.style.height;
//         element.dataset.displayIndex = state.displayIndex;
//         element.dataset.iconName = state.iconName;
        
//         // Recreate the icon if needed
//         if (!element.querySelector('i')) {
//             const icon = document.createElement('i');
//             icon.className = 'material-icons';
//             icon.textContent = state.iconName;
//             icon.style.color = state.style.color;
//             icon.style.fontSize = state.style.fontSize;
//             element.innerHTML = '';
//             element.appendChild(icon);
            
//             // Re-add delete button and resize handle
//             const deleteBtn = document.createElement('div');
//             deleteBtn.className = 'delete-btn';
//             deleteBtn.innerHTML = '×';
//             deleteBtn.addEventListener('click', (e) => {
//                 e.stopPropagation();
//                 deleteIconElement(element);
//             });
//             element.appendChild(deleteBtn);
            
//             const resizeHandle = document.createElement('div');
//             resizeHandle.className = 'resize-handle';
//             element.appendChild(resizeHandle);
//         } else {
//             const icon = element.querySelector('i');
//             icon.style.color = state.style.color;
//             icon.style.fontSize = state.style.fontSize;
//         }
//     } else {
//         element.textContent = state.text;
//         element.style.fontSize = state.style.fontSize;
//         element.style.fontFamily = state.style.fontFamily;
//         element.style.color = state.style.color;
//         element.style.fontWeight = state.style.fontWeight;
//         element.style.fontStyle = state.style.fontStyle;
//         element.style.left = state.style.left;
//         element.style.top = state.style.top;
//         element.dataset.displayIndex = state.displayIndex;
//     }
// }     

function updateThumbnailArrows() {
            // Remove all existing arrows
            document.querySelectorAll('.thumbnail-arrow').forEach(arrow => arrow.remove());
            
            // Add new arrows
            const thumbnails = document.querySelectorAll('.thumbnail-item');
            thumbnails.forEach((thumb, index) => {
                if (index < thumbnails.length - 1) {
                    const arrow = document.createElement('div');
                    arrow.className = 'thumbnail-arrow';
                    arrow.innerHTML = '<i class="fas fa-arrows-alt-h"></i>';
                    arrow.style.left = (thumb.offsetLeft + thumb.offsetWidth + 5) + 'px';
                    thumbnailContainer.appendChild(arrow);
                }
            });
        }
 
        function undo() {
            if (undoStack.length > 0) {
                const action = undoStack.pop();
                
                if (action.action === 'add') {
                    // Was an add action, now remove
                    if (action.type === 'text') {
                        const index = textElements.indexOf(action.element);
                        if (index !== -1) {
                            textElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'whiteout') {
                        const index = whiteoutElements.indexOf(action.element);
                        if (index !== -1) {
                            whiteoutElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'image') {
                        const index = imageElements.indexOf(action.element);
                        if (index !== -1) {
                            imageElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'drawing') {
                        const index = drawingElements.indexOf(action.element);
                        if (index !== -1) {
                            drawingElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'shape') {
                        const index = shapeElements.indexOf(action.element);
                        if (index !== -1) {
                            shapeElements.splice(index, 1);
                            action.element.remove();
                        }
                    }
                    redoStack.push(action);
                } else if (action.action === 'modify') {
                    // Was a modify action, restore previous state
                    const currentState = getElementState(action.element, action.type);
                    setElementState(action.element, action.state, action.type);
                    redoStack.push({
                        action: 'modify',
                        element: action.element,
                        state: currentState,
                        type: action.type
                    });
                } else if (action.action === 'delete') {
                    // Was a delete action, now add back
                    const displayIndex = action.state.displayIndex;
                    const pageContainer = canvasContainer.children[displayIndex];
                    
                    if (action.type === 'image') {
                        const element = document.createElement('div');
                        element.className = 'image-element';
                        element.dataset.displayIndex = displayIndex;
                        
                        const img = document.createElement('img');
                        img.src = action.state.src;
                        element.appendChild(img);
                        
                        element.style.left = action.state.style.left;
                        element.style.top = action.state.style.top;
                        element.style.width = action.state.style.width;
                        element.style.height = action.state.style.height;
                        
                        // Add delete button
                        const deleteBtn = document.createElement('div');
                        deleteBtn.className = 'delete-btn';
                        deleteBtn.innerHTML = '×';
                        deleteBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            deleteImageElement(element);
                        });
                        element.appendChild(deleteBtn);
                        
                        // Add resize handle
                        const resizeHandle = document.createElement('div');
                        resizeHandle.className = 'resize-handle';
                        element.appendChild(resizeHandle);
                        
                        // Add event listeners
                        element.addEventListener('click', (e) => {
                            e.stopPropagation();
                            selectElement(element);
                        });
                        
                        // Drag functionality
                        element.addEventListener('mousedown', (e) => {
                            if (e.target === element || e.target === img) {
                                isDragging = true;
                                selectElement(element);
                                
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX - rect.left;
                                dragOffsetY = e.clientY - rect.top;
                                
                                e.preventDefault();
                            } else if (e.target === resizeHandle) {
                                isResizing = true;
                                resizeStartWidth = parseInt(element.style.width);
                                resizeStartHeight = parseInt(element.style.height);
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX;
                                dragOffsetY = e.clientY;
                                
                                e.preventDefault();
                                e.stopPropagation();
                            }
                        });
                        
                        pageContainer.appendChild(element);
                        imageElements.push(element);
                        action.element = element;
                    } else if (action.type === 'drawing') {
                        const element = document.createElement('canvas');
                        element.className = 'drawing-element';
                        element.dataset.displayIndex = displayIndex;
                        element.width = pageContainer.offsetWidth;
                        element.height = pageContainer.offsetHeight;
                        element.style.left = '0';
                        element.style.top = '0';
                        element.style.width = '100%';
                        element.style.height = '100%';
                        
                        // Add delete button
                        const deleteBtn = document.createElement('div');
                        deleteBtn.className = 'delete-btn';
                        deleteBtn.innerHTML = '×';
                        deleteBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            deleteDrawingElement(element);
                        });
                        element.appendChild(deleteBtn);
                        
                        // Add event listener for selection
                        element.addEventListener('click', (e) => {
                            e.stopPropagation();
                            selectElement(element);
                        });
                        
                        pageContainer.appendChild(element);
                        drawingElements.push(element);
                        
                        const img = new Image();
                        img.onload = function() {
                            const ctx = element.getContext('2d');
                            ctx.drawImage(img, 0, 0);
                        };
                        img.src = action.state.imageData;
                        
                        action.element = element;
                    } else if (action.type === 'shape') {
                        const element = document.createElement('div');
                        element.className = 'shape-element';
                        element.dataset.displayIndex = displayIndex;
                        
                        // Create the shape inside the element
                        const shape = document.createElement('div');
                        shape.className = `${action.state.shapeType}-shape`;
                        shape.style.color = action.state.style.color;
                        element.appendChild(shape);
                        
                        element.style.left = action.state.style.left;
                        element.style.top = action.state.style.top;
                        element.style.width = action.state.style.width;
                        element.style.height = action.state.style.height;
                        
                        // Add delete button
                        const deleteBtn = document.createElement('div');
                        deleteBtn.className = 'delete-btn';
                        deleteBtn.innerHTML = '×';
                        deleteBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            deleteShapeElement(element);
                        });
                        element.appendChild(deleteBtn);
                        
                        // Add resize handle
                        const resizeHandle = document.createElement('div');
                        resizeHandle.className = 'resize-handle';
                        element.appendChild(resizeHandle);
                        
                        // Add event listeners
                        element.addEventListener('click', (e) => {
                            e.stopPropagation();
                            selectElement(element);
                        });
                        
                        // Drag functionality
                        element.addEventListener('mousedown', (e) => {
                            if (e.target === element || e.target === shape) {
                                isDragging = true;
                                selectElement(element);
                                
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX - rect.left;
                                dragOffsetY = e.clientY - rect.top;
                                
                                e.preventDefault();
                            } else if (e.target === resizeHandle) {
                                isResizing = true;
                                resizeStartWidth = parseInt(element.style.width);
                                resizeStartHeight = parseInt(element.style.height);
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX;
                                dragOffsetY = e.clientY;
                                
                                e.preventDefault();
                                e.stopPropagation();
                            }
                        });
                        
                        pageContainer.appendChild(element);
                        shapeElements.push(element);
                        action.element = element;
                    } else {
                        pageContainer.appendChild(action.element);
                    }
                    
                    if (action.type === 'text') {
                        textElements.push(action.element);
                    } else if (action.type === 'whiteout') {
                        whiteoutElements.push(action.element);
                    }
                    
                    selectElement(action.element);
                    redoStack.push(action);
                }
            }
        }

        function redo() {
            if (redoStack.length > 0) {
                const action = redoStack.pop();
                
                if (action.action === 'add') {
                    // Was an undone add action, now add again
                    const displayIndex = action.state.displayIndex;
                    const pageContainer = canvasContainer.children[displayIndex];
                    
                    if (action.type === 'image') {
                        const element = document.createElement('div');
                        element.className = 'image-element';
                        element.dataset.displayIndex = displayIndex;
                        
                        const img = document.createElement('img');
                        img.src = action.state.src;
                        element.appendChild(img);
                        
                        element.style.left = action.state.style.left;
                        element.style.top = action.state.style.top;
                        element.style.width = action.state.style.width;
                        element.style.height = action.state.style.height;
                        
                        // Add delete button
                        const deleteBtn = document.createElement('div');
                        deleteBtn.className = 'delete-btn';
                        deleteBtn.innerHTML = '×';
                        deleteBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            deleteImageElement(element);
                        });
                        element.appendChild(deleteBtn);
                        
                        // Add resize handle
                        const resizeHandle = document.createElement('div');
                        resizeHandle.className = 'resize-handle';
                        element.appendChild(resizeHandle);
                        
                        // Add event listeners
                        element.addEventListener('click', (e) => {
                            e.stopPropagation();
                            selectElement(element);
                        });
                        
                        // Drag functionality
                        element.addEventListener('mousedown', (e) => {
                            if (e.target === element || e.target === img) {
                                isDragging = true;
                                selectElement(element);
                                
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX - rect.left;
                                dragOffsetY = e.clientY - rect.top;
                                
                                e.preventDefault();
                            } else if (e.target === resizeHandle) {
                                isResizing = true;
                                resizeStartWidth = parseInt(element.style.width);
                                resizeStartHeight = parseInt(element.style.height);
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX;
                                dragOffsetY = e.clientY;
                                
                                e.preventDefault();
                                e.stopPropagation();
                            }
                        });
                        
                        pageContainer.appendChild(element);
                        imageElements.push(element);
                        action.element = element;
                    } else if (action.type === 'drawing') {
                        const element = document.createElement('canvas');
                        element.className = 'drawing-element';
                        element.dataset.displayIndex = displayIndex;
                        element.width = pageContainer.offsetWidth;
                        element.height = pageContainer.offsetHeight;
                        element.style.left = '0';
                        element.style.top = '0';
                        element.style.width = '100%';
                        element.style.height = '100%';
                        
                        // Add delete button
                        const deleteBtn = document.createElement('div');
                        deleteBtn.className = 'delete-btn';
                        deleteBtn.innerHTML = '×';
                        deleteBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            deleteDrawingElement(element);
                        });
                        element.appendChild(deleteBtn);
                        
                        // Add event listener for selection
                        element.addEventListener('click', (e) => {
                            e.stopPropagation();
                            selectElement(element);
                        });
                        
                        pageContainer.appendChild(element);
                        drawingElements.push(element);
                        
                        const img = new Image();
                        img.onload = function() {
                            const ctx = element.getContext('2d');
                            ctx.drawImage(img, 0, 0);
                        };
                        img.src = action.state.imageData;
                        
                        action.element = element;
                    } else if (action.type === 'shape') {
                        const element = document.createElement('div');
                        element.className = 'shape-element';
                        element.dataset.displayIndex = displayIndex;
                        
                        // Create the shape inside the element
                        const shape = document.createElement('div');
                        shape.className = `${action.state.shapeType}-shape`;
                        shape.style.color = action.state.style.color;
                        element.appendChild(shape);
                        
                        element.style.left = action.state.style.left;
                        element.style.top = action.state.style.top;
                        element.style.width = action.state.style.width;
                        element.style.height = action.state.style.height;
                        
                        // Add delete button
                        const deleteBtn = document.createElement('div');
                        deleteBtn.className = 'delete-btn';
                        deleteBtn.innerHTML = '×';
                        deleteBtn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            deleteShapeElement(element);
                        });
                        element.appendChild(deleteBtn);
                        
                        // Add resize handle
                        const resizeHandle = document.createElement('div');
                        resizeHandle.className = 'resize-handle';
                        element.appendChild(resizeHandle);
                        
                        // Add event listeners
                        element.addEventListener('click', (e) => {
                            e.stopPropagation();
                            selectElement(element);
                        });
                        
                        // Drag functionality
                        element.addEventListener('mousedown', (e) => {
                            if (e.target === element || e.target === shape) {
                                isDragging = true;
                                selectElement(element);
                                
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX - rect.left;
                                dragOffsetY = e.clientY - rect.top;
                                
                                e.preventDefault();
                            } else if (e.target === resizeHandle) {
                                isResizing = true;
                                resizeStartWidth = parseInt(element.style.width);
                                resizeStartHeight = parseInt(element.style.height);
                                const rect = element.getBoundingClientRect();
                                dragOffsetX = e.clientX;
                                dragOffsetY = e.clientY;
                                
                                e.preventDefault();
                                e.stopPropagation();
                            }
                        });
                        
                        pageContainer.appendChild(element);
                        shapeElements.push(element);
                        action.element = element;
                    } else {
                        pageContainer.appendChild(action.element);
                    }
                    
                    if (action.type === 'text') {
                        textElements.push(action.element);
                    } else if (action.type === 'whiteout') {
                        whiteoutElements.push(action.element);
                    }
                    
                    selectElement(action.element);
                    undoStack.push(action);
                } else if (action.action === 'modify') {
                    // Was an undone modify action, now reapply
                    const currentState = getElementState(action.element, action.type);
                    setElementState(action.element, action.state, action.type);
                    undoStack.push({
                        action: 'modify',
                        element: action.element,
                        state: currentState,
                        type: action.type
                    });
                } else if (action.action === 'delete') {
                    // Was an undone delete action, now delete again
                    if (action.type === 'text') {
                        const index = textElements.indexOf(action.element);
                        if (index !== -1) {
                            textElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'whiteout') {
                        const index = whiteoutElements.indexOf(action.element);
                        if (index !== -1) {
                            whiteoutElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'image') {
                        const index = imageElements.indexOf(action.element);
                        if (index !== -1) {
                            imageElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'drawing') {
                        const index = drawingElements.indexOf(action.element);
                        if (index !== -1) {
                            drawingElements.splice(index, 1);
                            action.element.remove();
                        }
                    } else if (action.type === 'shape') {
                        const index = shapeElements.indexOf(action.element);
                        if (index !== -1) {
                            shapeElements.splice(index, 1);
                            action.element.remove();
                        }
                    }
                    undoStack.push(action);
                }
            }
        }


// Show compression results
function showCompressionResults(originalSize, compressedSize, reduction) {
    // Create overlay
    const overlay = document.createElement('div');
    overlay.className = 'compression-result-overlay';
    overlay.innerHTML = `
        <div class="compression-results">
            <h3>Compression Results</h3>
            <div class="size-comparison">
                <div class="original-size">
                    <span class="size-label">Original Size</span>
                    <span class="size-value">${formatBytes(originalSize)}</span>
                </div>
                <div class="compressed-size">
                    <span class="size-label">Compressed Size</span>
                    <span class="size-value">${formatBytes(compressedSize)}</span>
                </div>
            </div>
            <div class="reduction">
                <div class="reduction-label">Size Reduction</div>
                <div class="reduction-value">${reduction}%</div>
            </div>
            <button class="btn btn-primary mt-3" onclick="this.parentElement.parentElement.remove()">Close</button>
        </div>
    `;
    
    document.body.appendChild(overlay);
    
    // Close when clicking outside
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            overlay.remove();
        }
    });
}

// Helper function to format bytes
function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 Bytes';
    
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

// Add this to your existing helper functions
function downloadBytes(bytes, filename) {
    // Add 'qwikpdf' before the file extension
    const nameWithoutExt = filename.replace(/\.pdf$/i, '');
    const newFilename = `${nameWithoutExt}_qwikpdf.pdf`;
    
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = newFilename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
         showThankYouPopup();
    }, 100);
}

// Updated downloadSinglePage function
async function downloadSinglePage(pageId) {
    if (!pdfDocs.length) return;

    const downloadBtn = document.querySelector('.btn-primary.btn-sm');
    try {
        setButtonLoading(downloadBtn, true);
        showLoader();
        const pageIndex = allPages.findIndex(p => p.id === pageId);
        if (pageIndex === -1) {
            showNotification("Page not found");
            return;
        }

        const { PDFDocument, rgb, degrees } = PDFLib;
        const pdfDoc = await PDFDocument.create();
        
        const pageInfo = allPages[pageIndex];
        const originalPdf = pdfDocs[pageInfo.pdfIndex].pdf;
        const pageNum = pageInfo.pageNum;
        
        // Load the original page with rotation
        const originalBytes = await originalPdf.getData();
        const originalDoc = await PDFDocument.load(originalBytes);
        const [originalPage] = await pdfDoc.copyPages(originalDoc, [pageNum - 1]);
        const newPage = pdfDoc.addPage(originalPage);
        
        // Apply stored rotation
        newPage.setRotation(degrees(pageInfo.rotation || 0));

        // Get page dimensions and scaling factors
        const { width: pdfWidth, height: pdfHeight } = newPage.getSize();
        const canvas = canvases[pageIndex];
        const xScale = pdfWidth / canvas.width;
        const yScale = pdfHeight / canvas.height;

        // Function to clean elements (remove delete buttons)
        const cleanElement = (element) => {
            const clone = element.cloneNode(true);
            const deleteButtons = clone.querySelectorAll('.delete-btn, .resize-handle');
            deleteButtons.forEach(btn => btn.remove());
            return clone;
        };

        // Function to safely parse position values
        const parsePosition = (value) => {
            const parsed = parseFloat(value);
            return isNaN(parsed) ? 0 : parsed;
        };

        // Add whiteout elements
        const pageWhiteouts = whiteoutElements.filter(el => 
            parseInt(el.dataset.displayIndex) === pageIndex &&
            !el.classList.contains('delete-btn')
        );
        for (const element of pageWhiteouts) {
            const x = parsePosition(element.style.left) * xScale;
            const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
            const width = parsePosition(element.style.width) * xScale;
            const height = parsePosition(element.style.height) * yScale;
            
            if (!isNaN(x) && !isNaN(y) && !isNaN(width) && !isNaN(height)) {
                newPage.drawRectangle({
                    x,
                    y,
                    width,
                    height,
                    color: rgb(1, 1, 1),
                    borderWidth: 0
                });
            }
        }

        // Add text elements
        const pageTextElements = textElements.filter(el => parseInt(el.dataset.displayIndex) === pageIndex);
        for (const element of pageTextElements) {
            try {
                const cleanEl = cleanElement(element);
                const computedStyle = window.getComputedStyle(element);
                
                // Get background color if it exists
                const bgColor = computedStyle.backgroundColor;
                const hasBackground = bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent';
                
                if (hasBackground) {
                    // Draw background rectangle first
                    const elementRect = element.getBoundingClientRect();
                    const canvasRect = canvas.getBoundingClientRect();
                    
                    const bgX = (elementRect.left - canvasRect.left) * xScale;
                    const bgY = pdfHeight - (elementRect.top - canvasRect.top + elementRect.height) * yScale;
                    const bgWidth = elementRect.width * xScale;
                    const bgHeight = elementRect.height * yScale;
                    
                    // Parse background color
                    const parseColor = (colorStr) => {
                        if (colorStr.startsWith('rgb(')) {
                            const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                            return rgb(r/255, g/255, b/255);
                        } else if (colorStr.startsWith('rgba(')) {
                            const [r, g, b, a] = colorStr.match(/[\d.]+/g).map(Number);
                            return { color: rgb(r/255, g/255, b/255), opacity: a };
                        }
                        return rgb(0, 0, 0); // Default to black
                    };
                    
                    const bgColorParsed = parseColor(bgColor);
                    if (bgColorParsed.opacity !== undefined) {
                        newPage.drawRectangle({
                            x: bgX,
                            y: bgY,
                            width: bgWidth,
                            height: bgHeight,
                            color: bgColorParsed.color,
                            opacity: bgColorParsed.opacity,
                            borderWidth: 0
                        });
                    } else {
                        newPage.drawRectangle({
                            x: bgX,
                            y: bgY,
                            width: bgWidth,
                            height: bgHeight,
                            color: bgColorParsed,
                            borderWidth: 0
                        });
                    }
                }

                // Create a temporary span to measure text position
                const tempSpan = document.createElement('span');
                tempSpan.textContent = cleanEl.textContent;
                tempSpan.style.font = computedStyle.font;
                tempSpan.style.letterSpacing = computedStyle.letterSpacing;
                tempSpan.style.visibility = 'hidden';
                tempSpan.style.position = 'absolute';
                tempSpan.style.whiteSpace = 'nowrap';
                
                document.body.appendChild(tempSpan);
                const textRect = tempSpan.getBoundingClientRect();
                document.body.removeChild(tempSpan);
                
                // Get element and canvas positions
                const elementRect = element.getBoundingClientRect();
                const canvasRect = canvas.getBoundingClientRect();
                
                // Calculate PDF coordinates
                const x = (elementRect.left - canvasRect.left) * xScale;
                const y = pdfHeight - (elementRect.top - canvasRect.top + textRect.height) * yScale;
                
                // Font properties
                const fontSize = parseFloat(computedStyle.fontSize) * yScale;
                const isBold = computedStyle.fontWeight === 'bold' || 
                               computedStyle.fontWeight >= '600' || 
                               computedStyle.fontWeight === '700';
                const isItalic = computedStyle.fontStyle === 'italic';

                // Determine the correct PDF font based on family and style
                let pdfFontFamily;
                if (computedStyle.fontFamily.includes('Times')) {
                    if (isBold && isItalic) pdfFontFamily = 'Times-BoldItalic';
                    else if (isBold) pdfFontFamily = 'Times-Bold';
                    else if (isItalic) pdfFontFamily = 'Times-Italic';
                    else pdfFontFamily = 'Times-Roman';
                } 
                else if (computedStyle.fontFamily.includes('Courier')) {
                    if (isBold && isItalic) pdfFontFamily = 'Courier-BoldOblique';
                    else if (isBold) pdfFontFamily = 'Courier-Bold';
                    else if (isItalic) pdfFontFamily = 'Courier-Oblique';
                    else pdfFontFamily = 'Courier';
                } 
                else { // Default to Helvetica
                    if (isBold && isItalic) pdfFontFamily = 'Helvetica-BoldOblique';
                    else if (isBold) pdfFontFamily = 'Helvetica-Bold';
                    else if (isItalic) pdfFontFamily = 'Helvetica-Oblique';
                    else pdfFontFamily = 'Helvetica';
                }

                // Color parsing
                const getTextColor = () => {
                    const colorStr = computedStyle.color;
                    if (colorStr.startsWith('rgb(')) {
                        const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                        return rgb(r/255, g/255, b/255);
                    } else if (colorStr.startsWith('#')) {
                        const hex = colorStr.slice(1);
                        const r = parseInt(hex.substring(0, 2), 16)/255;
                        const g = parseInt(hex.substring(2, 4), 16)/255;
                        const b = parseInt(hex.substring(4, 6), 16)/255;
                        return rgb(r, g, b);
                    }
                    return rgb(0, 0, 0); // Default to black
                };

                // Draw text
                const font = await pdfDoc.embedFont(pdfFontFamily);
                newPage.drawText(cleanEl.textContent, {
                    x,
                    y,
                    size: fontSize,
                    font,
                    color: getTextColor(),
                    opacity: 1
                });
                
            } catch (error) {
                console.error('Error processing text element:', error);
                continue;
            }
        }

        // Add image elements
        const pageImageElements = imageElements.filter(el => 
            parseInt(el.dataset.displayIndex) === pageIndex
        );
        for (const [index, element] of pageImageElements.entries()) {
            const img = element.querySelector('img');
            if (!img) continue;

            // Calculate dimensions accounting for CSS transforms
            const style = window.getComputedStyle(element);
            const transform = style.transform;

            let elementWidth, elementHeight;

            if (transform && transform !== 'none') {
                const rect = element.getBoundingClientRect();
                elementWidth = rect.width;
                elementHeight = rect.height;
            } else {
                elementWidth = parseFloat(style.width) || img.naturalWidth;
                elementHeight = parseFloat(style.height) || img.naturalHeight;
            }

            const x = parseFloat(style.left) * xScale;
            const y = pdfHeight - (parseFloat(style.top) * yScale) - (elementHeight * yScale);

            const width = Math.max(1, elementWidth * xScale);
            const height = Math.max(1, elementHeight * yScale);

            try {
                let image;
                
                if (img.src.startsWith('blob:')) {
                    const response = await fetch(img.src);
                    const blob = await response.blob();
                    if (blob.type.includes('png')) {
                        image = await pdfDoc.embedPng(await blob.arrayBuffer());
                    } else {
                        image = await pdfDoc.embedJpg(await blob.arrayBuffer());
                    }
                }
                else if (img.src.startsWith('data:')) {
                    if (img.src.includes('image/png')) {
                        image = await pdfDoc.embedPng(img.src);
                    } else {
                        image = await pdfDoc.embedJpg(img.src);
                    }
                }
                else {
                    image = await embedViaCanvasFallback(img);
                }

                if (image) {
                    newPage.drawImage(image, { x, y, width, height });
                }
            } catch (error) {
                console.error('Error embedding image:', error);
            }
        }

        // Add highlights
        const pageHighlights = drawingElements.filter(el => 
            parseInt(el.dataset.displayIndex) === pageIndex && 
            el.classList.contains('highlighter')
        );
        for (const element of pageHighlights) {
            try {
                const tempCanvas = document.createElement('canvas');
                tempCanvas.width = element.width;
                tempCanvas.height = element.height;
                const ctx = tempCanvas.getContext('2d');
                
                ctx.fillStyle = 'rgba(255, 255, 0, 0.3)';
                ctx.globalCompositeOperation = 'multiply';
                ctx.drawImage(element, 0, 0);
                
                const imgData = tempCanvas.toDataURL('image/png');
                const image = await pdfDoc.embedPng(imgData);
                
                newPage.drawImage(image, {
                    x: 0,
                    y: 0,
                    width: pdfWidth,
                    height: pdfHeight,
                    opacity: 0.3
                });
            } catch (error) {
                console.error('Error embedding highlight:', error);
            }
        }

        // Add other drawings
        const pageDrawings = drawingElements.filter(el => 
            parseInt(el.dataset.displayIndex) === pageIndex && 
            !el.classList.contains('highlighter')
        );
        for (const element of pageDrawings) {
            try {
                const imgData = element.toDataURL('image/png');
                const image = await pdfDoc.embedPng(imgData);
                newPage.drawImage(image, {
                    x: 0,
                    y: 0,
                    width: pdfWidth,
                    height: pdfHeight
                });
            } catch (error) {
                console.error('Error embedding drawing:', error);
            }
        }

        // Add shapes
        const pageShapes = shapeElements.filter(el => 
            parseInt(el.dataset.displayIndex) === pageIndex &&
            !el.classList.contains('delete-btn')
        );
        for (const element of pageShapes) {
            const shape = element.querySelector('div');
            if (!shape) continue;
            
            const x = parsePosition(element.style.left) * xScale;
            const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
            const width = parsePosition(element.style.width) * xScale;
            const height = parsePosition(element.style.height) * yScale;
            
            if (isNaN(x) || isNaN(y) || isNaN(width) || isNaN(height)) continue;
            
            let color = rgb(0, 0, 0);
            const computedStyle = window.getComputedStyle(shape);
            const colorStr = computedStyle.color || computedStyle.backgroundColor;
            
            if (colorStr.startsWith('rgb(')) {
                const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                color = rgb(r/255, g/255, b/255);
            } else if (colorStr.startsWith('#')) {
                const hex = colorStr.slice(1);
                const r = parseInt(hex.substr(0, 2), 16)/255;
                const g = parseInt(hex.substr(2, 2), 16)/255;
                const b = parseInt(hex.substr(4, 2), 16)/255;
                color = rgb(r, g, b);
            }
            
            if (shape.classList.contains('rectangle-shape')) {
                newPage.drawRectangle({
                    x,
                    y,
                    width,
                    height,
                    borderColor: color,
                    borderWidth: 2
                });
            } else if (shape.classList.contains('circle-shape')) {
                const centerX = x + (width / 2);
                const centerY = y + (height / 2);
                const radius = Math.min(width, height) / 2;
                
                newPage.drawCircle({
                    x: centerX,
                    y: centerY,
                    size: radius,
                    borderColor: color,
                    borderWidth: 2
                });
            } else if (shape.classList.contains('arrow-shape')) {
                // Draw the arrow line
                newPage.drawLine({
                    start: { x, y: y + height/2 },
                    end: { x: x + width, y: y + height/2 },
                    thickness: 2,
                    color
                });
                
                // Draw the arrowhead
                const arrowSize = 10 * xScale;
                const arrowHeight = 5 * yScale;
                
                newPage.drawLine({
                    start: { x: x + width, y: y + height/2 },
                    end: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                    thickness: 2,
                    color
                });
                
                newPage.drawLine({
                    start: { x: x + width, y: y + height/2 },
                    end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                    thickness: 2,
                    color
                });
                
                newPage.drawLine({
                    start: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                    end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                    thickness: 2,
                    color
                });
            } else if (shape.classList.contains('line-shape')) {
                newPage.drawLine({
                    start: { x, y: y + height/2 },
                    end: { x: x + width, y: y + height/2 },
                    thickness: 2,
                    color
                });
            }
        }

        // Add symbols
    // Add icon elements
const pageIconElements = iconElements.filter(el => parseInt(el.dataset.displayIndex) === i);
for (const element of pageIconElements) {
    const iconData = await processIconElementForPDF(element, pdfDoc, xScale, yScale, pdfHeight);
    if (iconData) {
        newPage.drawImage(iconData.image, {
            x: iconData.x,
            y: iconData.y,
            width: iconData.width,
            height: iconData.height
        });
    }
}

        const pdfBytes = await pdfDoc.save();
        downloadBytes(pdfBytes, `page_${pageIndex + 1}_qwikpdf.pdf`);
    } catch (error) {
        console.error("Download error:", error);
        showNotification("Failed to download page");
    } finally {
        setButtonLoading(downloadBtn, false);
        hideLoader();
    }
}
// Download all pages as separate PDFs in a ZIP
async function downloadAllPagesAsZip() {
    if (pdfDocs.length === 0) {
        alert('Please upload at least one PDF first.');
        return;
    }
    showLoader(); // Show loader when starting
 const splitBtn = document.querySelector('.btn-success.btn-sm');
    try {
         setButtonLoading(splitBtn, true);
        const zip = new JSZip();
          const { PDFDocument, rgb, degrees } = PDFLib; // Added degrees
        
        // Process pages in order
        for (let i = 0; i < allPages.length; i++) {
            const pageInfo = allPages[i];
            const originalPdf = pdfDocs[pageInfo.pdfIndex].pdf;
            const pageNum = pageInfo.pageNum;
            
            const pdfDoc = await PDFDocument.create();
            
            // Load original page
               // Load original page with rotation
            const originalBytes = await originalPdf.getData();
            const originalDoc = await PDFDocument.load(originalBytes);
            const [originalPage] = await pdfDoc.copyPages(originalDoc, [pageNum - 1]);
            const newPage = pdfDoc.addPage(originalPage);
            
            // Apply stored rotation (NEW)
            newPage.setRotation(degrees(pageInfo.rotation || 0));
            
            // Get precise dimensions
            const { width: pdfWidth, height: pdfHeight } = newPage.getSize();
            const canvas = canvases[i];
            
            // Calculate scaling factors
            const xScale = pdfWidth / canvas.width;
            const yScale = pdfHeight / canvas.height;
            
            // Function to clean elements (remove delete buttons)
            const cleanElement = (element) => {
                const clone = element.cloneNode(true);
                const deleteButtons = clone.querySelectorAll('.delete-btn, .resize-handle');
                deleteButtons.forEach(btn => btn.remove());
                return clone;
            };

            // Function to safely parse position values
            const parsePosition = (value) => {
                const parsed = parseFloat(value);
                return isNaN(parsed) ? 0 : parsed;
            };
     // Add whiteout elements
            const pageWhiteouts = whiteoutElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i &&
                !el.classList.contains('delete-btn')
            );
            for (const element of pageWhiteouts) {
                const x = parsePosition(element.style.left) * xScale;
                const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
                const width = parsePosition(element.style.width) * xScale;
                const height = parsePosition(element.style.height) * yScale;
                
                if (!isNaN(x) && !isNaN(y) && !isNaN(width) && !isNaN(height)) {
                    newPage.drawRectangle({
                        x,
                        y,
                        width,
                        height,
                        color: rgb(1, 1, 1),
                        borderWidth: 0
                    });
                }
            }

            // Add text elements
          const pageTextElements = textElements.filter(el => parseInt(el.dataset.displayIndex) === i);
            for (const element of pageTextElements) {
                try {
                    const cleanEl = cleanElement(element);
                    const computedStyle = window.getComputedStyle(element);
                    

                       // Get background color if it exists
        const bgColor = computedStyle.backgroundColor;
        const hasBackground = bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent';
        
        if (hasBackground) {
            // Draw background rectangle first
            const elementRect = element.getBoundingClientRect();
            const canvasRect = canvas.getBoundingClientRect();
            
            const bgX = (elementRect.left - canvasRect.left) * xScale;
            const bgY = pdfHeight - (elementRect.top - canvasRect.top + elementRect.height) * yScale;
            const bgWidth = elementRect.width * xScale;
            const bgHeight = elementRect.height * yScale;
            
            // Parse background color
            const parseColor = (colorStr) => {
                if (colorStr.startsWith('rgb(')) {
                    const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                    return rgb(r/255, g/255, b/255);
                } else if (colorStr.startsWith('rgba(')) {
                    const [r, g, b, a] = colorStr.match(/[\d.]+/g).map(Number);
                    return { color: rgb(r/255, g/255, b/255), opacity: a };
                }
                return rgb(0, 0, 0); // Default to black
            };
            
            const bgColorParsed = parseColor(bgColor);
            if (bgColorParsed.opacity !== undefined) {
                newPage.drawRectangle({
                    x: bgX,
                    y: bgY,
                    width: bgWidth,
                    height: bgHeight,
                    color: bgColorParsed.color,
                    opacity: bgColorParsed.opacity,
                    borderWidth: 0
                });
            } else {
                newPage.drawRectangle({
                    x: bgX,
                    y: bgY,
                    width: bgWidth,
                    height: bgHeight,
                    color: bgColorParsed,
                    borderWidth: 0
                });
            }
        }
                    // Create a temporary span to measure text position
                    const tempSpan = document.createElement('span');
                    tempSpan.textContent = cleanEl.textContent;
                    tempSpan.style.font = computedStyle.font;
                    tempSpan.style.letterSpacing = computedStyle.letterSpacing;
                    tempSpan.style.visibility = 'hidden';
                    tempSpan.style.position = 'absolute';
                    tempSpan.style.whiteSpace = 'nowrap';
                    
                    document.body.appendChild(tempSpan);
                    const textRect = tempSpan.getBoundingClientRect();
                    document.body.removeChild(tempSpan);
                    
                    // Get element and canvas positions
                    const elementRect = element.getBoundingClientRect();
                    const canvasRect = canvases[i].getBoundingClientRect();
                    
                    // Calculate PDF coordinates
                    const x = (elementRect.left - canvasRect.left) * xScale;
                    const y = pdfHeight - (elementRect.top - canvasRect.top + textRect.height) * yScale;
                    
                    // Font properties
              // Font properties
const fontSize = parseFloat(computedStyle.fontSize) * yScale;
const isBold = computedStyle.fontWeight === 'bold' || 
               computedStyle.fontWeight >= '600' || 
               computedStyle.fontWeight === '700';
const isItalic = computedStyle.fontStyle === 'italic';

// Determine the correct PDF font based on family and style
let pdfFontFamily;
if (computedStyle.fontFamily.includes('Times')) {
    if (isBold && isItalic) pdfFontFamily = 'Times-BoldItalic';
    else if (isBold) pdfFontFamily = 'Times-Bold';
    else if (isItalic) pdfFontFamily = 'Times-Italic';
    else pdfFontFamily = 'Times-Roman';
} 
else if (computedStyle.fontFamily.includes('Courier')) {
    if (isBold && isItalic) pdfFontFamily = 'Courier-BoldOblique';
    else if (isBold) pdfFontFamily = 'Courier-Bold';
    else if (isItalic) pdfFontFamily = 'Courier-Oblique';
    else pdfFontFamily = 'Courier';
} 
else { // Default to Helvetica
    if (isBold && isItalic) pdfFontFamily = 'Helvetica-BoldOblique';
    else if (isBold) pdfFontFamily = 'Helvetica-Bold';
    else if (isItalic) pdfFontFamily = 'Helvetica-Oblique';
    else pdfFontFamily = 'Helvetica';
}

// Color parsing
const getTextColor = () => {
    const colorStr = computedStyle.color;
    if (colorStr.startsWith('rgb(')) {
        const [r, g, b] = colorStr.match(/\d+/g).map(Number);
        return rgb(r/255, g/255, b/255);
    } else if (colorStr.startsWith('#')) {
        const hex = colorStr.slice(1);
        const r = parseInt(hex.substring(0, 2), 16)/255;
        const g = parseInt(hex.substring(2, 4), 16)/255;
        const b = parseInt(hex.substring(4, 6), 16)/255;
        return rgb(r, g, b);
    }
    return rgb(0, 0, 0); // Default to black
};

// Draw text
const font = await pdfDoc.embedFont(pdfFontFamily);
newPage.drawText(cleanEl.textContent, {
    x,
    y,
    size: fontSize,
    font,
    color: getTextColor(),
    opacity: 1
});
                    
                } catch (error) {
                    console.error('Error processing text element:', error);
                    continue;
                }
            }

            // Add image elements
            const pageImageElements = imageElements.filter(el => parseInt(el.dataset.displayIndex) === i);
            for (const [index, element] of pageImageElements.entries()) {
                const img = element.querySelector('img');
                if (!img) continue;

                // Calculate dimensions accounting for CSS transforms
                const style = window.getComputedStyle(element);
                const transform = style.transform;

                let elementWidth, elementHeight;

                if (transform && transform !== 'none') {
                    const rect = element.getBoundingClientRect();
                    elementWidth = rect.width;
                    elementHeight = rect.height;
                } else {
                    elementWidth = parseFloat(style.width) || img.naturalWidth;
                    elementHeight = parseFloat(style.height) || img.naturalHeight;
                }

                const x = parseFloat(style.left) * xScale;
                const y = pdfHeight - (parseFloat(style.top) * yScale) - (elementHeight * yScale);

                const width = Math.max(1, elementWidth * xScale);
                const height = Math.max(1, elementHeight * yScale);

                try {
                    let image;
                    
                    if (img.src.startsWith('blob:')) {
                        const response = await fetch(img.src);
                        const blob = await response.blob();
                        if (blob.type.includes('png')) {
                            image = await pdfDoc.embedPng(await blob.arrayBuffer());
                        } else {
                            image = await pdfDoc.embedJpg(await blob.arrayBuffer());
                        }
                    }
                    else if (img.src.startsWith('data:')) {
                        if (img.src.includes('image/png')) {
                            image = await pdfDoc.embedPng(img.src);
                        } else {
                            image = await pdfDoc.embedJpg(img.src);
                        }
                    }
                    else {
                        image = await embedViaCanvasFallback(img);
                    }

                    if (image) {
                        newPage.drawImage(image, { x, y, width, height });
                    }
                } catch (error) {
                    console.error('Error embedding image:', error);
                }
            }

            // Add highlights
            const pageHighlights = drawingElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i && 
                el.classList.contains('highlighter')
            );
            for (const element of pageHighlights) {
                try {
                    const tempCanvas = document.createElement('canvas');
                    tempCanvas.width = element.width;
                    tempCanvas.height = element.height;
                    const ctx = tempCanvas.getContext('2d');
                    
                    ctx.fillStyle = 'rgba(255, 255, 0, 0.3)';
                    ctx.globalCompositeOperation = 'multiply';
                    ctx.drawImage(element, 0, 0);
                    
                    const imgData = tempCanvas.toDataURL('image/png');
                    const image = await pdfDoc.embedPng(imgData);
                    
                    newPage.drawImage(image, {
                        x: 0,
                        y: 0,
                        width: pdfWidth,
                        height: pdfHeight,
                        opacity: 0.3
                    });
                } catch (error) {
                    console.error('Error embedding highlight:', error);
                }
            }

            // Add other drawings
            const pageDrawings = drawingElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i && 
                !el.classList.contains('highlighter')
            );
            for (const element of pageDrawings) {
                try {
                    const imgData = element.toDataURL('image/png');
                    const image = await pdfDoc.embedPng(imgData);
                    newPage.drawImage(image, {
                        x: 0,
                        y: 0,
                        width: pdfWidth,
                        height: pdfHeight
                    });
                } catch (error) {
                    console.error('Error embedding drawing:', error);
                }
            }

       
            // Add shapes

                 const pageShapes = shapeElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i &&
                !el.classList.contains('delete-btn')
            );
            for (const element of pageShapes) {
                const shape = element.querySelector('div');
                if (!shape) continue;
                
                const x = parsePosition(element.style.left) * xScale;
                const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
                const width = parsePosition(element.style.width) * xScale;
                const height = parsePosition(element.style.height) * yScale;
                
                if (isNaN(x) || isNaN(y) || isNaN(width) || isNaN(height)) continue;
                
                let color = rgb(0, 0, 0);
                const computedStyle = window.getComputedStyle(shape);
                const colorStr = computedStyle.color || computedStyle.backgroundColor;
                
                if (colorStr.startsWith('rgb(')) {
                    const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                    color = rgb(r/255, g/255, b/255);
                } else if (colorStr.startsWith('#')) {
                    const hex = colorStr.slice(1);
                    const r = parseInt(hex.substr(0, 2), 16)/255;
                    const g = parseInt(hex.substr(2, 2), 16)/255;
                    const b = parseInt(hex.substr(4, 2), 16)/255;
                    color = rgb(r, g, b);
                }
                
                if (shape.classList.contains('rectangle-shape')) {
                    newPage.drawRectangle({
                        x,
                        y,
                        width,
                        height,
                        borderColor: color,
                        borderWidth: 2
                    });
                } else if (shape.classList.contains('circle-shape')) {
                    // Improved circle drawing with precise positioning
                    const centerX = x + (width / 2);
                    const centerY = y + (height / 2);
                    const radius = Math.min(width, height) / 2;
                    
                    newPage.drawCircle({
                        x: centerX,
                        y: centerY,
                        size: radius,
                        borderColor: color,
                        borderWidth: 2
                    });
                } else if (shape.classList.contains('arrow-shape')) {
                    // Draw the arrow line
                    newPage.drawLine({
                        start: { x, y: y + height/2 },
                        end: { x: x + width, y: y + height/2 },
                        thickness: 2,
                        color
                    });
                    
                    // Draw the arrowhead as two lines (triangle)
                    const arrowSize = 10 * xScale;
                    const arrowHeight = 5 * yScale;
                    
                    // First line of arrowhead
                    newPage.drawLine({
                        start: { x: x + width, y: y + height/2 },
                        end: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                        thickness: 2,
                        color
                    });
                    
                    // Second line of arrowhead
                    newPage.drawLine({
                        start: { x: x + width, y: y + height/2 },
                        end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                        thickness: 2,
                        color
                    });
                    
                    // Connect the arrowhead lines
                    newPage.drawLine({
                        start: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                        end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                        thickness: 2,
                        color
                    });
                } else if (shape.classList.contains('line-shape')) {
                    newPage.drawLine({
                        start: { x, y: y + height/2 },
                        end: { x: x + width, y: y + height/2 },
                        thickness: 2,
                        color
                    });
                }
            }
// Add watermark elements to PDF
const pageWatermarks = watermarkElements.filter(el => parseInt(el.dataset.displayIndex) === i);
for (const element of pageWatermarks) {
    const computedStyle = window.getComputedStyle(element);
    const text = element.textContent;
    const fontSize = parseFloat(computedStyle.fontSize) * yScale;
    const opacity = parseFloat(computedStyle.opacity);
    
    // Parse color
    let color = rgb(0.8, 0.8, 0.8); // Default light gray
    const colorStr = computedStyle.color;
    if (colorStr.startsWith('rgb(')) {
        const [r, g, b] = colorStr.match(/\d+/g).map(Number);
        color = rgb(r/255, g/255, b/255);
    } else if (colorStr.startsWith('#')) {
        const hex = colorStr.slice(1);
        const r = parseInt(hex.substring(0, 2), 16)/255;
        const g = parseInt(hex.substring(2, 4), 16)/255;
        const b = parseInt(hex.substring(4, 6), 16)/255;
        color = rgb(r, g, b);
    }
    
    // Get rotation
    const transform = computedStyle.transform;
    let rotation = 45; // Default
    if (transform && transform !== 'none') {
        const match = transform.match(/rotate\(([^)]+)deg\)/);
        if (match) {
            rotation = parseFloat(match[1]);
        }
    }
    
    // Draw watermark text
    const font = await pdfDoc.embedFont('Helvetica-Bold');
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    const textHeight = font.heightAtSize(fontSize);
    
    // Center the text on the page
    const x = (pdfWidth - textWidth) / 2;
    const y = (pdfHeight - textHeight) / 2;
    
    newPage.drawText(text, {
        x,
        y,
        size: fontSize,
        font,
        color,
        opacity,
        rotate: degrees(rotation)
    });
}
        // Add icon elements
const pageIconElements = iconElements.filter(el => parseInt(el.dataset.displayIndex) === i);
for (const element of pageIconElements) {
    const iconData = await processIconElementForPDF(element, pdfDoc, xScale, yScale, pdfHeight);
    if (iconData) {
        newPage.drawImage(iconData.image, {
            x: iconData.x,
            y: iconData.y,
            width: iconData.width,
            height: iconData.height
        });
    }
}

            // Save the PDF to zip
            hasUnsavedChanges = false;
            const pdfBytes = await pdfDoc.save();
           zip.file(`page_${i + 1}_qwikpdf.pdf`, pdfBytes)
        }
        
        // Generate and download the zip file
        const content = await zip.generateAsync({ type: 'blob' });
        saveAs(content, 'split_pages_qwikpdf.zip');
    } catch (error) {
        console.error('Error generating PDF:', error);
        alert('An error occurred while generating the PDF. Please try again.');
    }finally {
       
    setButtonLoading(splitBtn, false);
    hideLoader(); // Hide loader when done
    showThankYouPopup();
  }
}
async function downloadEditedPDFZIP() {
    if (pdfDocs.length === 0) {
        alert('Please upload at least one PDF first.');
        return;
    }
    showLoader();
    const downloadBtn = document.querySelector('.btn-primary.btn-sm');
    
    try {
        setButtonLoading(downloadBtn, true);
        const { PDFDocument, rgb, degrees } = PDFLib;
        const zip = new JSZip();
        
        // Process each PDF file separately
        for (let pdfIndex = 0; pdfIndex < pdfDocs.length; pdfIndex++) {
            const pdfDocInfo = pdfDocs[pdfIndex];
            const originalFileName = pdfDocInfo.file.name.replace('.pdf', '');
            const pdfDoc = await PDFDocument.create();
            
            // Get all pages for this specific PDF
            const pdfPages = allPages.filter(page => page.pdfIndex === pdfIndex);
            
            // Process pages for this PDF
            for (let i = 0; i < pdfPages.length; i++) {
                const pageInfo = pdfPages[i];
                const originalPdf = pdfDocInfo.pdf;
                const pageNum = pageInfo.pageNum;
                
                // Load original page with rotation
                const originalBytes = await originalPdf.getData();
                const originalDoc = await PDFDocument.load(originalBytes);
                const [originalPage] = await pdfDoc.copyPages(originalDoc, [pageNum - 1]);
                const newPage = pdfDoc.addPage(originalPage);
                
                // Apply stored rotation
                newPage.setRotation(degrees(pageInfo.rotation || 0));
                
                // Get precise dimensions
                const { width: pdfWidth, height: pdfHeight } = newPage.getSize();
                const displayIndex = allPages.findIndex(p => p.pdfIndex === pdfIndex && p.pageNum === pageNum);
                const canvas = canvases[displayIndex];
                
                if (!canvas) continue;
                
                // Calculate scaling factors
                const xScale = pdfWidth / canvas.width;
                const yScale = pdfHeight / canvas.height;
                
                // Function to safely parse position values
                const parsePosition = (value) => {
                    const parsed = parseFloat(value);
                    return isNaN(parsed) ? 0 : parsed;
                };

                // Add whiteout elements for this page
                const pageWhiteouts = whiteoutElements.filter(el => 
                    parseInt(el.dataset.displayIndex) === displayIndex &&
                    !el.classList.contains('delete-btn')
                );
                for (const element of pageWhiteouts) {
                    const x = parsePosition(element.style.left) * xScale;
                    const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
                    const width = parsePosition(element.style.width) * xScale;
                    const height = parsePosition(element.style.height) * yScale;
                    
                    if (!isNaN(x) && !isNaN(y) && !isNaN(width) && !isNaN(height)) {
                        newPage.drawRectangle({
                            x,
                            y,
                            width,
                            height,
                            color: rgb(1, 1, 1),
                            borderWidth: 0
                        });
                    }
                }

                // Add text elements for this page
                const pageTextElements = textElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex);
                for (const element of pageTextElements) {
                    try {
                        // Function to clean elements (remove delete buttons)
                        const cleanElement = (element) => {
                            const clone = element.cloneNode(true);
                            const deleteButtons = clone.querySelectorAll('.delete-btn, .resize-handle');
                            deleteButtons.forEach(btn => btn.remove());
                            return clone;
                        };

                        const cleanEl = cleanElement(element);
                        const computedStyle = window.getComputedStyle(element);
                        
                        // Get background color if it exists
                        const bgColor = computedStyle.backgroundColor;
                        const hasBackground = bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent';
                        
                        if (hasBackground) {
                            // Draw background rectangle first
                            const elementRect = element.getBoundingClientRect();
                            const canvasRect = canvas.getBoundingClientRect();
                            
                            const bgX = (elementRect.left - canvasRect.left) * xScale;
                            const bgY = pdfHeight - (elementRect.top - canvasRect.top + elementRect.height) * yScale;
                            const bgWidth = elementRect.width * xScale;
                            const bgHeight = elementRect.height * yScale;
                            
                            // Parse background color
                            const parseColor = (colorStr) => {
                                if (colorStr.startsWith('rgb(')) {
                                    const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                                    return rgb(r/255, g/255, b/255);
                                } else if (colorStr.startsWith('rgba(')) {
                                    const [r, g, b, a] = colorStr.match(/[\d.]+/g).map(Number);
                                    return { color: rgb(r/255, g/255, b/255), opacity: a };
                                }
                                return rgb(0, 0, 0);
                            };
                            
                            const bgColorParsed = parseColor(bgColor);
                            if (bgColorParsed.opacity !== undefined) {
                                newPage.drawRectangle({
                                    x: bgX,
                                    y: bgY,
                                    width: bgWidth,
                                    height: bgHeight,
                                    color: bgColorParsed.color,
                                    opacity: bgColorParsed.opacity,
                                    borderWidth: 0
                                });
                            } else {
                                newPage.drawRectangle({
                                    x: bgX,
                                    y: bgY,
                                    width: bgWidth,
                                    height: bgHeight,
                                    color: bgColorParsed,
                                    borderWidth: 0
                                });
                            }
                        }
                        
                        // Create a temporary span to measure text position
                        const tempSpan = document.createElement('span');
                        tempSpan.textContent = cleanEl.textContent;
                        tempSpan.style.font = computedStyle.font;
                        tempSpan.style.letterSpacing = computedStyle.letterSpacing;
                        tempSpan.style.visibility = 'hidden';
                        tempSpan.style.position = 'absolute';
                        tempSpan.style.whiteSpace = 'nowrap';
                        
                        document.body.appendChild(tempSpan);
                        const textRect = tempSpan.getBoundingClientRect();
                        document.body.removeChild(tempSpan);
                        
                        // Get element and canvas positions
                        const elementRect = element.getBoundingClientRect();
                        const canvasRect = canvas.getBoundingClientRect();
                        
                        // Calculate PDF coordinates
                        const x = (elementRect.left - canvasRect.left) * xScale;
                        const y = pdfHeight - (elementRect.top - canvasRect.top + textRect.height) * yScale;
                        
                        // Font properties
                        const fontSize = parseFloat(computedStyle.fontSize) * yScale;
                        const isBold = computedStyle.fontWeight === 'bold' || 
                                       computedStyle.fontWeight >= '600' || 
                                       computedStyle.fontWeight === '700';
                        const isItalic = computedStyle.fontStyle === 'italic';

                        // Determine the correct PDF font
                        let pdfFontFamily;
                        if (computedStyle.fontFamily.includes('Times')) {
                            if (isBold && isItalic) pdfFontFamily = 'Times-BoldItalic';
                            else if (isBold) pdfFontFamily = 'Times-Bold';
                            else if (isItalic) pdfFontFamily = 'Times-Italic';
                            else pdfFontFamily = 'Times-Roman';
                        } 
                        else if (computedStyle.fontFamily.includes('Courier')) {
                            if (isBold && isItalic) pdfFontFamily = 'Courier-BoldOblique';
                            else if (isBold) pdfFontFamily = 'Courier-Bold';
                            else if (isItalic) pdfFontFamily = 'Courier-Oblique';
                            else pdfFontFamily = 'Courier';
                        } 
                        else {
                            if (isBold && isItalic) pdfFontFamily = 'Helvetica-BoldOblique';
                            else if (isBold) pdfFontFamily = 'Helvetica-Bold';
                            else if (isItalic) pdfFontFamily = 'Helvetica-Oblique';
                            else pdfFontFamily = 'Helvetica';
                        }

                        // Color parsing
                        const getTextColor = () => {
                            const colorStr = computedStyle.color;
                            if (colorStr.startsWith('rgb(')) {
                                const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                                return rgb(r/255, g/255, b/255);
                            } else if (colorStr.startsWith('#')) {
                                const hex = colorStr.slice(1);
                                const r = parseInt(hex.substring(0, 2), 16)/255;
                                const g = parseInt(hex.substring(2, 4), 16)/255;
                                const b = parseInt(hex.substring(4, 6), 16)/255;
                                return rgb(r, g, b);
                            }
                            return rgb(0, 0, 0);
                        };

                        // Draw text
                        const font = await pdfDoc.embedFont(pdfFontFamily);
                        newPage.drawText(cleanEl.textContent, {
                            x,
                            y,
                            size: fontSize,
                            font,
                            color: getTextColor(),
                            opacity: 1
                        });
                        
                    } catch (error) {
                        console.error('Error processing text element:', error);
                        continue;
                    }
                }
// Add watermark elements to PDF
const pageWatermarks = watermarkElements.filter(el => parseInt(el.dataset.displayIndex) === i);
for (const element of pageWatermarks) {
    const computedStyle = window.getComputedStyle(element);
    const text = element.textContent;
    const fontSize = parseFloat(computedStyle.fontSize) * yScale;
    const opacity = parseFloat(computedStyle.opacity);
    
    // Parse color
    let color = rgb(0.8, 0.8, 0.8); // Default light gray
    const colorStr = computedStyle.color;
    if (colorStr.startsWith('rgb(')) {
        const [r, g, b] = colorStr.match(/\d+/g).map(Number);
        color = rgb(r/255, g/255, b/255);
    } else if (colorStr.startsWith('#')) {
        const hex = colorStr.slice(1);
        const r = parseInt(hex.substring(0, 2), 16)/255;
        const g = parseInt(hex.substring(2, 4), 16)/255;
        const b = parseInt(hex.substring(4, 6), 16)/255;
        color = rgb(r, g, b);
    }
    
    // Get rotation
    const transform = computedStyle.transform;
    let rotation = 45; // Default
    if (transform && transform !== 'none') {
        const match = transform.match(/rotate\(([^)]+)deg\)/);
        if (match) {
            rotation = parseFloat(match[1]);
        }
    }
    
    // Draw watermark text
    const font = await pdfDoc.embedFont('Helvetica-Bold');
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    const textHeight = font.heightAtSize(fontSize);
    
    // Center the text on the page
    const x = (pdfWidth - textWidth) / 2;
    const y = (pdfHeight - textHeight) / 2;
    
    newPage.drawText(text, {
        x,
        y,
        size: fontSize,
        font,
        color,
        opacity,
        rotate: degrees(rotation)
    });
}
                // Add image elements for this page
                const pageImageElements = imageElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex);
                for (const element of pageImageElements) {
                    const img = element.querySelector('img');
                    if (!img) continue;

                    const style = window.getComputedStyle(element);
                    const transform = style.transform;

                    let elementWidth, elementHeight;

                    if (transform && transform !== 'none') {
                        const rect = element.getBoundingClientRect();
                        elementWidth = rect.width;
                        elementHeight = rect.height;
                    } else {
                        elementWidth = parseFloat(style.width) || img.naturalWidth;
                        elementHeight = parseFloat(style.height) || img.naturalHeight;
                    }

                    const x = parseFloat(style.left) * xScale;
                    const y = pdfHeight - (parseFloat(style.top) * yScale) - (elementHeight * yScale);
                    const width = Math.max(1, elementWidth * xScale);
                    const height = Math.max(1, elementHeight * yScale);

                    try {
                        let image;
                        
                        if (img.src.startsWith('blob:')) {
                            const response = await fetch(img.src);
                            const blob = await response.blob();
                            if (blob.type.includes('png')) {
                                image = await pdfDoc.embedPng(await blob.arrayBuffer());
                            } else {
                                image = await pdfDoc.embedJpg(await blob.arrayBuffer());
                            }
                        }
                        else if (img.src.startsWith('data:')) {
                            if (img.src.includes('image/png')) {
                                image = await pdfDoc.embedPng(img.src);
                            } else {
                                image = await pdfDoc.embedJpg(img.src);
                            }
                        }
                        else {
                            image = await embedViaCanvasFallback(img);
                        }

                        if (image) {
                            newPage.drawImage(image, { x, y, width, height });
                        }
                    } catch (error) {
                        console.error('Error embedding image:', error);
                    }
                }

                // Add highlights for this page
                const pageHighlights = drawingElements.filter(el => 
                    parseInt(el.dataset.displayIndex) === displayIndex && 
                    el.classList.contains('highlighter')
                );
                for (const element of pageHighlights) {
                    try {
                        const tempCanvas = document.createElement('canvas');
                        tempCanvas.width = element.width;
                        tempCanvas.height = element.height;
                        const ctx = tempCanvas.getContext('2d');
                        
                        ctx.fillStyle = 'rgba(255, 255, 0, 0.3)';
                        ctx.globalCompositeOperation = 'multiply';
                        ctx.drawImage(element, 0, 0);
                        
                        const imgData = tempCanvas.toDataURL('image/png');
                        const image = await pdfDoc.embedPng(imgData);
                        
                        newPage.drawImage(image, {
                            x: 0,
                            y: 0,
                            width: pdfWidth,
                            height: pdfHeight,
                            opacity: 0.3
                        });
                    } catch (error) {
                        console.error('Error embedding highlight:', error);
                    }
                }

                // Add other drawings for this page
                const pageDrawings = drawingElements.filter(el => 
                    parseInt(el.dataset.displayIndex) === displayIndex && 
                    !el.classList.contains('highlighter')
                );
                for (const element of pageDrawings) {
                    try {
                        const imgData = element.toDataURL('image/png');
                        const image = await pdfDoc.embedPng(imgData);
                        newPage.drawImage(image, {
                            x: 0,
                            y: 0,
                            width: pdfWidth,
                            height: pdfHeight
                        });
                    } catch (error) {
                        console.error('Error embedding drawing:', error);
                    }
                }

                // Add shapes for this page
                const pageShapes = shapeElements.filter(el => 
                    parseInt(el.dataset.displayIndex) === displayIndex &&
                    !el.classList.contains('delete-btn')
                );
                for (const element of pageShapes) {
                    const shape = element.querySelector('div');
                    if (!shape) continue;
                    
                    const x = parsePosition(element.style.left) * xScale;
                    const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
                    const width = parsePosition(element.style.width) * xScale;
                    const height = parsePosition(element.style.height) * yScale;
                    
                    if (isNaN(x) || isNaN(y) || isNaN(width) || isNaN(height)) continue;
                    
                    let color = rgb(0, 0, 0);
                    const computedStyle = window.getComputedStyle(shape);
                    const colorStr = computedStyle.color || computedStyle.backgroundColor;
                    
                    if (colorStr.startsWith('rgb(')) {
                        const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                        color = rgb(r/255, g/255, b/255);
                    } else if (colorStr.startsWith('#')) {
                        const hex = colorStr.slice(1);
                        const r = parseInt(hex.substr(0, 2), 16)/255;
                        const g = parseInt(hex.substr(2, 2), 16)/255;
                        const b = parseInt(hex.substr(4, 2), 16)/255;
                        color = rgb(r, g, b);
                    }
                    
                    if (shape.classList.contains('rectangle-shape')) {
                        newPage.drawRectangle({
                            x,
                            y,
                            width,
                            height,
                            borderColor: color,
                            borderWidth: 2
                        });
                    } else if (shape.classList.contains('circle-shape')) {
                        const centerX = x + (width / 2);
                        const centerY = y + (height / 2);
                        const radius = Math.min(width, height) / 2;
                        
                        newPage.drawCircle({
                            x: centerX,
                            y: centerY,
                            size: radius,
                            borderColor: color,
                            borderWidth: 2
                        });
                    } else if (shape.classList.contains('arrow-shape')) {
                        newPage.drawLine({
                            start: { x, y: y + height/2 },
                            end: { x: x + width, y: y + height/2 },
                            thickness: 2,
                            color
                        });
                        
                        const arrowSize = 10 * xScale;
                        const arrowHeight = 5 * yScale;
                        
                        newPage.drawLine({
                            start: { x: x + width, y: y + height/2 },
                            end: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                            thickness: 2,
                            color
                        });
                        
                        newPage.drawLine({
                            start: { x: x + width, y: y + height/2 },
                            end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                            thickness: 2,
                            color
                        });
                        
                        newPage.drawLine({
                            start: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                            end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                            thickness: 2,
                            color
                        });
                    } else if (shape.classList.contains('line-shape')) {
                        newPage.drawLine({
                            start: { x, y: y + height/2 },
                            end: { x: x + width, y: y + height/2 },
                            thickness: 2,
                            color
                        });
                    }
                }

                // Add icon elements for this page
                const pageIconElements = iconElements.filter(el => parseInt(el.dataset.displayIndex) === displayIndex);
                for (const element of pageIconElements) {
                    const iconData = await processIconElementForPDF(element, pdfDoc, xScale, yScale, pdfHeight);
                    if (iconData) {
                        newPage.drawImage(iconData.image, {
                            x: iconData.x,
                            y: iconData.y,
                            width: iconData.width,
                            height: iconData.height
                        });
                    }
                }
            }
            
            // Save this PDF to the ZIP
            const pdfBytes = await pdfDoc.save();
            const fileName = `${originalFileName}_edited.pdf`;
            zip.file(fileName, pdfBytes);
        }
        
        // Generate and download ZIP file
        const content = await zip.generateAsync({ type: 'blob' });
        const timestamp = new Date().toISOString().slice(0, 19).replace(/[:.]/g, '-');
        const zipFileName = `qwikpdf_edited_files_${timestamp}.zip`;
        
        saveAs(content, zipFileName);
        hasUnsavedChanges = false;
        
        showNotification(`Downloaded ${pdfDocs.length} PDF file(s) as ZIP`);
        
    } catch (error) {
        console.error('Error generating PDFs:', error);
        alert('An error occurred while generating the PDFs. Please try again.');
    } finally {
        
        setButtonLoading(downloadBtn, false);
        hideLoader();
        showThankYouPopup();
    }
}
// Download merged PDF
 async function downloadEditedPDF() {
    if (pdfDocs.length === 0) {
        alert('Please upload at least one PDF first.');
        return;
    }
    showLoader(); // Show loader when starting
const downloadBtn = document.querySelector('.btn-primary.btn-sm');
    try {
         setButtonLoading(downloadBtn, true);
          const { PDFDocument, rgb, degrees } = PDFLib; // Added degrees
        const pdfDoc = await PDFDocument.create();
        
        // Process pages in order
        for (let i = 0; i < allPages.length; i++) {
            const pageInfo = allPages[i];
            const originalPdf = pdfDocs[pageInfo.pdfIndex].pdf;
            const pageNum = pageInfo.pageNum;
            
            // Load original page
               // Load original page with rotation
            const originalBytes = await originalPdf.getData();
            const originalDoc = await PDFDocument.load(originalBytes);
            const [originalPage] = await pdfDoc.copyPages(originalDoc, [pageNum - 1]);
            const newPage = pdfDoc.addPage(originalPage);
            
            // Apply stored rotation (NEW)
            newPage.setRotation(degrees(pageInfo.rotation || 0));
            
            // Get precise dimensions
            const { width: pdfWidth, height: pdfHeight } = newPage.getSize();
            const canvas = canvases[i];
            
            // Calculate scaling factors
            const xScale = pdfWidth / canvas.width;
            const yScale = pdfHeight / canvas.height;
            
            // Function to clean elements (remove delete buttons)
            const cleanElement = (element) => {
                const clone = element.cloneNode(true);
                const deleteButtons = clone.querySelectorAll('.delete-btn, .resize-handle');
                deleteButtons.forEach(btn => btn.remove());
                return clone;
            };

            // Function to safely parse position values
            const parsePosition = (value) => {
                const parsed = parseFloat(value);
                return isNaN(parsed) ? 0 : parsed;
            };


             // Add whiteout elements
            const pageWhiteouts = whiteoutElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i &&
                !el.classList.contains('delete-btn')
            );
            for (const element of pageWhiteouts) {
                const x = parsePosition(element.style.left) * xScale;
                const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
                const width = parsePosition(element.style.width) * xScale;
                const height = parsePosition(element.style.height) * yScale;
                
                if (!isNaN(x) && !isNaN(y) && !isNaN(width) && !isNaN(height)) {
                    newPage.drawRectangle({
                        x,
                        y,
                        width,
                        height,
                        color: rgb(1, 1, 1),
                        borderWidth: 0
                    });
                }
            }

            // Add text elements
            const pageTextElements = textElements.filter(el => parseInt(el.dataset.displayIndex) === i);
            for (const element of pageTextElements) {
                try {
                    const cleanEl = cleanElement(element);
                    const computedStyle = window.getComputedStyle(element);
                    

                       // Get background color if it exists
        const bgColor = computedStyle.backgroundColor;
        const hasBackground = bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent';
        
        if (hasBackground) {
            // Draw background rectangle first
            const elementRect = element.getBoundingClientRect();
            const canvasRect = canvas.getBoundingClientRect();
            
            const bgX = (elementRect.left - canvasRect.left) * xScale;
            const bgY = pdfHeight - (elementRect.top - canvasRect.top + elementRect.height) * yScale;
            const bgWidth = elementRect.width * xScale;
            const bgHeight = elementRect.height * yScale;
            
            // Parse background color
            const parseColor = (colorStr) => {
                if (colorStr.startsWith('rgb(')) {
                    const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                    return rgb(r/255, g/255, b/255);
                } else if (colorStr.startsWith('rgba(')) {
                    const [r, g, b, a] = colorStr.match(/[\d.]+/g).map(Number);
                    return { color: rgb(r/255, g/255, b/255), opacity: a };
                }
                return rgb(0, 0, 0); // Default to black
            };
            
            const bgColorParsed = parseColor(bgColor);
            if (bgColorParsed.opacity !== undefined) {
                newPage.drawRectangle({
                    x: bgX,
                    y: bgY,
                    width: bgWidth,
                    height: bgHeight,
                    color: bgColorParsed.color,
                    opacity: bgColorParsed.opacity,
                    borderWidth: 0
                });
            } else {
                newPage.drawRectangle({
                    x: bgX,
                    y: bgY,
                    width: bgWidth,
                    height: bgHeight,
                    color: bgColorParsed,
                    borderWidth: 0
                });
            }
        }
                    // Create a temporary span to measure text position
                    const tempSpan = document.createElement('span');
                    tempSpan.textContent = cleanEl.textContent;
                    tempSpan.style.font = computedStyle.font;
                    tempSpan.style.letterSpacing = computedStyle.letterSpacing;
                    tempSpan.style.visibility = 'hidden';
                    tempSpan.style.position = 'absolute';
                    tempSpan.style.whiteSpace = 'nowrap';
                    
                    document.body.appendChild(tempSpan);
                    const textRect = tempSpan.getBoundingClientRect();
                    document.body.removeChild(tempSpan);
                    
                    // Get element and canvas positions
                    const elementRect = element.getBoundingClientRect();
                    const canvasRect = canvases[i].getBoundingClientRect();
                    
                    // Calculate PDF coordinates
                    const x = (elementRect.left - canvasRect.left) * xScale;
                    const y = pdfHeight - (elementRect.top - canvasRect.top + textRect.height) * yScale;
                    
                    // Font properties
              // Font properties
const fontSize = parseFloat(computedStyle.fontSize) * yScale;
const isBold = computedStyle.fontWeight === 'bold' || 
               computedStyle.fontWeight >= '600' || 
               computedStyle.fontWeight === '700';
const isItalic = computedStyle.fontStyle === 'italic';

// Determine the correct PDF font based on family and style
let pdfFontFamily;
if (computedStyle.fontFamily.includes('Times')) {
    if (isBold && isItalic) pdfFontFamily = 'Times-BoldItalic';
    else if (isBold) pdfFontFamily = 'Times-Bold';
    else if (isItalic) pdfFontFamily = 'Times-Italic';
    else pdfFontFamily = 'Times-Roman';
} 
else if (computedStyle.fontFamily.includes('Courier')) {
    if (isBold && isItalic) pdfFontFamily = 'Courier-BoldOblique';
    else if (isBold) pdfFontFamily = 'Courier-Bold';
    else if (isItalic) pdfFontFamily = 'Courier-Oblique';
    else pdfFontFamily = 'Courier';
} 
else { // Default to Helvetica
    if (isBold && isItalic) pdfFontFamily = 'Helvetica-BoldOblique';
    else if (isBold) pdfFontFamily = 'Helvetica-Bold';
    else if (isItalic) pdfFontFamily = 'Helvetica-Oblique';
    else pdfFontFamily = 'Helvetica';
}

// Color parsing
const getTextColor = () => {
    const colorStr = computedStyle.color;
    if (colorStr.startsWith('rgb(')) {
        const [r, g, b] = colorStr.match(/\d+/g).map(Number);
        return rgb(r/255, g/255, b/255);
    } else if (colorStr.startsWith('#')) {
        const hex = colorStr.slice(1);
        const r = parseInt(hex.substring(0, 2), 16)/255;
        const g = parseInt(hex.substring(2, 4), 16)/255;
        const b = parseInt(hex.substring(4, 6), 16)/255;
        return rgb(r, g, b);
    }
    return rgb(0, 0, 0); // Default to black
};

// Draw text
const font = await pdfDoc.embedFont(pdfFontFamily);
newPage.drawText(cleanEl.textContent, {
    x,
    y,
    size: fontSize,
    font,
    color: getTextColor(),
    opacity: 1
});
                    
                } catch (error) {
                    console.error('Error processing text element:', error);
                    continue;
                }
            }

            // Add image elements
            const pageImageElements = imageElements.filter(el => parseInt(el.dataset.displayIndex) === i);
            for (const [index, element] of pageImageElements.entries()) {
                const img = element.querySelector('img');
                if (!img) continue;

                // Calculate dimensions accounting for CSS transforms
                const style = window.getComputedStyle(element);
                const transform = style.transform;

                let elementWidth, elementHeight;

                if (transform && transform !== 'none') {
                    const rect = element.getBoundingClientRect();
                    elementWidth = rect.width;
                    elementHeight = rect.height;
                } else {
                    elementWidth = parseFloat(style.width) || img.naturalWidth;
                    elementHeight = parseFloat(style.height) || img.naturalHeight;
                }

                const x = parseFloat(style.left) * xScale;
                const y = pdfHeight - (parseFloat(style.top) * yScale) - (elementHeight * yScale);

                const width = Math.max(1, elementWidth * xScale);
                const height = Math.max(1, elementHeight * yScale);

                try {
                    let image;
                    
                    if (img.src.startsWith('blob:')) {
                        const response = await fetch(img.src);
                        const blob = await response.blob();
                        if (blob.type.includes('png')) {
                            image = await pdfDoc.embedPng(await blob.arrayBuffer());
                        } else {
                            image = await pdfDoc.embedJpg(await blob.arrayBuffer());
                        }
                    }
                    else if (img.src.startsWith('data:')) {
                        if (img.src.includes('image/png')) {
                            image = await pdfDoc.embedPng(img.src);
                        } else {
                            image = await pdfDoc.embedJpg(img.src);
                        }
                    }
                    else {
                        image = await embedViaCanvasFallback(img);
                    }

                    if (image) {
                        newPage.drawImage(image, { x, y, width, height });
                    }
                } catch (error) {
                    console.error('Error embedding image:', error);
                }
            }
// Add watermark elements to PDF
const pageWatermarks = watermarkElements.filter(el => parseInt(el.dataset.displayIndex) === i);
for (const element of pageWatermarks) {
    const computedStyle = window.getComputedStyle(element);
    const text = element.textContent;
    const fontSize = parseFloat(computedStyle.fontSize) * yScale;
    const opacity = parseFloat(computedStyle.opacity);
    
    // Parse color
    let color = rgb(0.8, 0.8, 0.8); // Default light gray
    const colorStr = computedStyle.color;
    if (colorStr.startsWith('rgb(')) {
        const [r, g, b] = colorStr.match(/\d+/g).map(Number);
        color = rgb(r/255, g/255, b/255);
    } else if (colorStr.startsWith('#')) {
        const hex = colorStr.slice(1);
        const r = parseInt(hex.substring(0, 2), 16)/255;
        const g = parseInt(hex.substring(2, 4), 16)/255;
        const b = parseInt(hex.substring(4, 6), 16)/255;
        color = rgb(r, g, b);
    }
    
    // Get rotation
    const transform = computedStyle.transform;
    let rotation = 45; // Default
    if (transform && transform !== 'none') {
        const match = transform.match(/rotate\(([^)]+)deg\)/);
        if (match) {
            rotation = parseFloat(match[1]);
        }
    }
    
    // Draw watermark text
    const font = await pdfDoc.embedFont('Helvetica-Bold');
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    const textHeight = font.heightAtSize(fontSize);
    
    // Center the text on the page
    const x = (pdfWidth - textWidth) / 2;
    const y = (pdfHeight - textHeight) / 2;
    
    newPage.drawText(text, {
        x,
        y,
        size: fontSize,
        font,
        color,
        opacity,
        rotate: degrees(rotation)
    });
}
            // Add highlights
            const pageHighlights = drawingElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i && 
                el.classList.contains('highlighter')
            );
            for (const element of pageHighlights) {
                try {
                    const tempCanvas = document.createElement('canvas');
                    tempCanvas.width = element.width;
                    tempCanvas.height = element.height;
                    const ctx = tempCanvas.getContext('2d');
                    
                    ctx.fillStyle = 'rgba(255, 255, 0, 0.3)';
                    ctx.globalCompositeOperation = 'multiply';
                    ctx.drawImage(element, 0, 0);
                    
                    const imgData = tempCanvas.toDataURL('image/png');
                    const image = await pdfDoc.embedPng(imgData);
                    
                    newPage.drawImage(image, {
                        x: 0,
                        y: 0,
                        width: pdfWidth,
                        height: pdfHeight,
                        opacity: 0.3
                    });
                } catch (error) {
                    console.error('Error embedding highlight:', error);
                }
            }

            // Add other drawings
            const pageDrawings = drawingElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i && 
                !el.classList.contains('highlighter')
            );
            for (const element of pageDrawings) {
                try {
                    const imgData = element.toDataURL('image/png');
                    const image = await pdfDoc.embedPng(imgData);
                    newPage.drawImage(image, {
                        x: 0,
                        y: 0,
                        width: pdfWidth,
                        height: pdfHeight
                    });
                } catch (error) {
                    console.error('Error embedding drawing:', error);
                }
            }

           
            // Add shapes
            const pageShapes = shapeElements.filter(el => 
                parseInt(el.dataset.displayIndex) === i &&
                !el.classList.contains('delete-btn')
            );
            for (const element of pageShapes) {
                const shape = element.querySelector('div');
                if (!shape) continue;
                
                const x = parsePosition(element.style.left) * xScale;
                const y = pdfHeight - (parsePosition(element.style.top) + parsePosition(element.style.height)) * yScale;
                const width = parsePosition(element.style.width) * xScale;
                const height = parsePosition(element.style.height) * yScale;
                
                if (isNaN(x) || isNaN(y) || isNaN(width) || isNaN(height)) continue;
                
                let color = rgb(0, 0, 0);
                const computedStyle = window.getComputedStyle(shape);
                const colorStr = computedStyle.color || computedStyle.backgroundColor;
                
                if (colorStr.startsWith('rgb(')) {
                    const [r, g, b] = colorStr.match(/\d+/g).map(Number);
                    color = rgb(r/255, g/255, b/255);
                } else if (colorStr.startsWith('#')) {
                    const hex = colorStr.slice(1);
                    const r = parseInt(hex.substr(0, 2), 16)/255;
                    const g = parseInt(hex.substr(2, 2), 16)/255;
                    const b = parseInt(hex.substr(4, 2), 16)/255;
                    color = rgb(r, g, b);
                }
                
                if (shape.classList.contains('rectangle-shape')) {
                    newPage.drawRectangle({
                        x,
                        y,
                        width,
                        height,
                        borderColor: color,
                        borderWidth: 2
                    });
                } else if (shape.classList.contains('circle-shape')) {
                    // Improved circle drawing with precise positioning
                    const centerX = x + (width / 2);
                    const centerY = y + (height / 2);
                    const radius = Math.min(width, height) / 2;
                    
                    newPage.drawCircle({
                        x: centerX,
                        y: centerY,
                        size: radius,
                        borderColor: color,
                        borderWidth: 2
                    });
                } else if (shape.classList.contains('arrow-shape')) {
                    // Draw the arrow line
                    newPage.drawLine({
                        start: { x, y: y + height/2 },
                        end: { x: x + width, y: y + height/2 },
                        thickness: 2,
                        color
                    });
                    
                    // Draw the arrowhead as two lines (triangle)
                    const arrowSize = 10 * xScale;
                    const arrowHeight = 5 * yScale;
                    
                    // First line of arrowhead
                    newPage.drawLine({
                        start: { x: x + width, y: y + height/2 },
                        end: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                        thickness: 2,
                        color
                    });
                    
                    // Second line of arrowhead
                    newPage.drawLine({
                        start: { x: x + width, y: y + height/2 },
                        end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                        thickness: 2,
                        color
                    });
                    
                    // Connect the arrowhead lines
                    newPage.drawLine({
                        start: { x: x + width - arrowSize, y: y + height/2 - arrowHeight },
                        end: { x: x + width - arrowSize, y: y + height/2 + arrowHeight },
                        thickness: 2,
                        color
                    });
                } else if (shape.classList.contains('line-shape')) {
                    newPage.drawLine({
                        start: { x, y: y + height/2 },
                        end: { x: x + width, y: y + height/2 },
                        thickness: 2,
                        color
                    });
                }
            }

 
// Add symbols
// Add icon elements
const pageIconElements = iconElements.filter(el => parseInt(el.dataset.displayIndex) === i);
for (const element of pageIconElements) {
    const iconData = await processIconElementForPDF(element, pdfDoc, xScale, yScale, pdfHeight);
    if (iconData) {
        newPage.drawImage(iconData.image, {
            x: iconData.x,
            y: iconData.y,
            width: iconData.width,
            height: iconData.height
        });
    }
}

      }
        // Save the PDF
        hasUnsavedChanges = false;
        const pdfBytes = await pdfDoc.save();
        downloadBytes(pdfBytes, 'document_qwikpdf.pdf');

    } catch (error) {
        console.error('Error generating PDF:', error);
        alert('An error occurred while generating the PDF. Please try again.');
    } finally {
    setButtonLoading(downloadBtn, false);
    hideLoader(); // Hide loader when done
  }
}

function clearAllChanges() {
    // Clear all element arrays
    watermarkElements = [];
    textElements = [];
    whiteoutElements = [];
    imageElements = [];
    drawingElements = [];
    shapeElements = [];
    symbolElements = [];
    
    // Clear undo/redo stacks
    undoStack = [];
    redoStack = [];
       iconElements = [];
    iconPlacementMode = false;
    pendingIcon = null;
    // Reset the unsaved changes flag
    hasUnsavedChanges = false;
      allPages.forEach(page => {
        if (page.ocrData) {
            page.ocrData.forEach(ocrWord => {
                if (ocrWord.element && ocrWord.element.parentNode) {
                    ocrWord.element.parentNode.removeChild(ocrWord.element);
                }
            });
            page.ocrData = [];
        }
    });
    
    // Remove all elements from the DOM
    document.querySelectorAll('.text-element, .whiteout-element, .image-element, .drawing-element, .shape-element, .symbol-element').forEach(el => el.remove());
}

// Updated renderSymbolAsImage function to match text styling
async function renderSymbolAsImage(
    pdfDoc, 
    page, 
    symbol, 
    x, 
    y, 
    size, 
    color, 
    fontFamily = 'Arial', 
    opacity = 1,
    width,
    height
) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    
    // Calculate exact dimensions needed
    const padding = 2; // Minimal padding to prevent clipping
    const canvasWidth = Math.ceil(width || size) + padding * 2;
    const canvasHeight = Math.ceil(height || size) + padding * 2;
    
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    
    // Draw symbol with exact metrics
    context.font = `${size}px ${fontFamily}`;
    context.fillStyle = `rgba(${Math.round(color.red * 255)}, ${Math.round(color.green * 255)}, ${Math.round(color.blue * 255)}, ${opacity})`;
    context.textAlign = 'left';
    context.textBaseline = 'top';
    context.fillText(symbol, padding, padding);
    
    try {
        // New approach using toDataURL instead of toBlob
        const imageData = canvas.toDataURL('image/png');
        const image = await pdfDoc.embedPng(imageData);
        
        page.drawImage(image, {
            x: x,
            y: y,
            width: width || size,
            height: height || size,
            opacity: opacity
        });
    } catch (error) {
        console.error('Error rendering symbol image:', error);
    }
}


// Update the renderSymbolAsImage function:

async function processImageForPDF(imgElement, pdfDoc, x, y, width, height) {
  try {
    // Step 1: Ensure image is loaded
    if (!imgElement.complete) {
      await new Promise((resolve, reject) => {
        imgElement.onload = resolve;
        imgElement.onerror = reject;
      });
    }

    // Step 2: Create canvas and draw image
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(width));
    canvas.height = Math.max(1, Math.floor(height));
    const ctx = canvas.getContext('2d');
    
    // Handle CORS issues
    try {
      ctx.drawImage(imgElement, 0, 0, canvas.width, canvas.height);
    } catch (e) {
      console.warn("Direct draw failed, trying fallback", e);
      const dataURL = await getImageDataURL(imgElement.src);
      await new Promise(resolve => {
        const tempImg = new Image();
        tempImg.onload = () => {
          ctx.drawImage(tempImg, 0, 0, canvas.width, canvas.height);
          resolve();
        };
        tempImg.src = dataURL;
      });
    }

    // Step 3: Try PNG first, then JPEG
    try {
      const pngData = canvas.toDataURL('image/png');
      const image = await pdfDoc.embedPng(pngData);
      return { image, x, y, width, height };
    } catch (pngError) {
      console.log("PNG embedding failed, trying JPEG", pngError);
      const jpgData = canvas.toDataURL('image/jpeg', 0.9);
      const image = await pdfDoc.embedJpg(jpgData);
      return { image, x, y, width, height };
    }
  } catch (error) {
    console.error("Image processing failed:", error);
    return null;
  }
}
//compress function
// Helper function to download the PDF
function downloadBytes(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
         showThankYouPopup();
    }, 100);
}

   // Helper function to convert RGB to HEX
        function rgbToHex(rgb) {
            if (rgb.startsWith('#')) return rgb;
            
            const match = rgb.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
            if (!match) return '#000000';
            
            function hex(x) {
                return ("0" + parseInt(x).toString(16)).slice(-2);
            }
            
            return "#" + hex(match[1]) + hex(match[2]) + hex(match[3]);
        }

        // Convert PDF pages to images
        async function convertPDFToImages() {
            if (pdfDocs.length === 0) {
                alert('Please upload at least one PDF first.');
                return;
            }
             showLoader();
 try {
            const format = document.getElementById('imageFormat').value;
            const mimeType = `image/${format}`;
            const zip = new JSZip();
            let hasMultiplePages = allPages.length > 1;

            // Process each page
            for (let i = 0; i < allPages.length; i++) {
                const pageInfo = allPages[i];
                const pdfDoc = pdfDocs[pageInfo.pdfIndex].pdf;
                const pageNum = pageInfo.pageNum;
                
                // Render the original PDF page to canvas
                const page = await pdfDoc.getPage(pageNum);
                const scale = 1.5;
                const viewport = page.getViewport({ scale: scale, rotation: pageInfo.rotation });
                
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d');
                canvas.width = viewport.width;
                canvas.height = viewport.height;
                
                await page.render({
                    canvasContext: context,
                    viewport: viewport
                }).promise;
                
                // Create a temporary container for rendering
                const tempContainer = document.createElement('div');
                tempContainer.style.position = 'relative';
                tempContainer.style.width = canvas.width + 'px';
                tempContainer.style.height = canvas.height + 'px';
                tempContainer.style.overflow = 'hidden';
                
                // Add the canvas background
                const bgImg = new Image();
                bgImg.src = canvas.toDataURL('image/jpeg', 0.8);
                bgImg.style.position = 'absolute';
                bgImg.style.left = '0';
                bgImg.style.top = '0';
                bgImg.style.width = '100%';
                bgImg.style.height = '100%';
                tempContainer.appendChild(bgImg);
                
                // Add all whiteout elements for this display index
                const pageWhiteoutElements = whiteoutElements.filter(el => parseInt(el.dataset.displayIndex) === i);
                pageWhiteoutElements.forEach(element => {
                    const clone = element.cloneNode(true);
                    clone.style.position = 'absolute';
                    clone.style.left = element.style.left;
                    clone.style.top = element.style.top;
                    clone.style.width = element.style.width;
                    clone.style.height = element.style.height;
                    clone.style.background = 'white';
                    clone.style.border = 'none';
                    
                    // Remove the delete button
                    const deleteBtn = clone.querySelector('.delete-btn');
                    if (deleteBtn) deleteBtn.remove();
                    
                    tempContainer.appendChild(clone);
                });
                
                // Add all text elements for this display index
                const pageTextElements = textElements.filter(el => parseInt(el.dataset.displayIndex) === i);
                pageTextElements.forEach(element => {
                    const clone = element.cloneNode(true);
                    clone.style.position = 'absolute';
                    clone.style.left = element.style.left;
                    clone.style.top = element.style.top;
                    clone.style.fontSize = element.style.fontSize;
                    clone.style.fontFamily = element.style.fontFamily;
                    clone.style.color = element.style.color;
                    clone.style.fontWeight = element.style.fontWeight;
                    clone.style.fontStyle = element.style.fontStyle;
                    clone.style.padding = '0';
                    clone.style.margin = '0';
                    clone.style.border = 'none';
                    clone.style.background = 'transparent';
                    clone.style.outline = 'none';
                    
                    // Remove the delete button
                    const deleteBtn = clone.querySelector('.delete-btn');
                    if (deleteBtn) deleteBtn.remove();
                    
                    tempContainer.appendChild(clone);
                });
                
                // Add all image elements for this display index
                const pageImageElements = imageElements.filter(el => parseInt(el.dataset.displayIndex) === i);
                pageImageElements.forEach(element => {
                    const clone = element.cloneNode(true);
                    clone.style.position = 'absolute';
                    clone.style.left = element.style.left;
                    clone.style.top = element.style.top;
                    clone.style.width = element.style.width;
                    clone.style.height = element.style.height;
                    clone.style.border = 'none';
                    
                    // Remove the delete and resize handles
                    const deleteBtn = clone.querySelector('.delete-btn');
                    if (deleteBtn) deleteBtn.remove();
                    const resizeHandle = clone.querySelector('.resize-handle');
                    if (resizeHandle) resizeHandle.remove();
                    
                    tempContainer.appendChild(clone);
                });
                
                // Add all drawing elements for this display index
            // In all three functions, find the part where drawing elements are processed and replace it with:
// In all three functions, find the part where drawing elements are processed and replace it with:
const pageDrawingElements = drawingElements.filter(el => parseInt(el.dataset.displayIndex) === i);
pageDrawingElements.forEach(element => {
    const processedCanvas = processDrawingForExport(element);
    processedCanvas.style.position = 'absolute';
    processedCanvas.style.left = '0';
    processedCanvas.style.top = '0';
    processedCanvas.style.width = '100%';
    processedCanvas.style.height = '100%';
    tempContainer.appendChild(processedCanvas);
});         // Add all shape elements for this display index
                const pageShapeElements = shapeElements.filter(el => parseInt(el.dataset.displayIndex) === i);
                pageShapeElements.forEach(element => {
                    const clone = element.cloneNode(true);
                    clone.style.position = 'absolute';
                    clone.style.left = element.style.left;
                    clone.style.top = element.style.top;
                    clone.style.width = element.style.width;
                    clone.style.height = element.style.height;
                    clone.style.border = 'none';
                    
                    // Remove the delete and resize handles
                    const deleteBtn = clone.querySelector('.delete-btn');
                    if (deleteBtn) deleteBtn.remove();
                    const resizeHandle = clone.querySelector('.resize-handle');
                    if (resizeHandle) resizeHandle.remove();
                    
                    tempContainer.appendChild(clone);
                });
                
                document.body.appendChild(tempContainer);
                
                // Use html2canvas to capture the composite image
                const canvasImg = await html2canvas(tempContainer, {
    scale: 2,
    logging: false,
    useCORS: true,
    allowTaint: true,
    backgroundColor: null,
    ignoreElements: (el) => false,
    onclone: (document) => {
        document.querySelectorAll('.highlighter').forEach(el => {
            el.style.mixBlendMode = 'multiply';
            el.style.opacity = '0.5';
        });
    }
});
                
                document.body.removeChild(tempContainer);
                
                // Get the image data
                const imgData = canvasImg.toDataURL(mimeType, 0.8);
                
                if (hasMultiplePages) {
                    // Add to zip file
                    const base64Data = imgData.split(',')[1];
                    zip.file(`page_${i + 1}.${format}`, base64Data, { base64: true });
                } else {
                    // For single page, download directly
                    const link = document.createElement('a');
                    link.href = imgData;
                    link.download = `page_${i + 1}.${format}`;
                    link.click();
                    return; // Exit after processing single page
                }
            }
            
            if (hasMultiplePages) {
                // Generate and download the zip file
                const content = await zip.generateAsync({ type: 'blob' });
                saveAs(content, 'pdf_pages_qwikpdf.zip');
            } } catch (error) {
        console.error('Error converting PDF to images:', error);
        showNotification('An error occurred while converting PDF to images');
    } finally {
        hideLoader(); // Hide loader when done
         showThankYouPopup();
    }
        }

        // Initialize
        document.getElementById('dropZone').addEventListener('dragover', allowDrop);
        document.getElementById('dropZone').addEventListener('dragleave', function() {
            this.style.borderColor = '#ced4da';
            this.style.backgroundColor = '#f8f9fa';
        });
       // document.getElementById('dropZone').addEventListener('drop', handleDrop);

        function renderHighlightToCanvas(sourceCanvas, targetCanvas) {
    const srcCtx = sourceCanvas.getContext('2d');
    const destCtx = targetCanvas.getContext('2d');
    
    // Create temporary canvas for processing
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = sourceCanvas.width;
    tempCanvas.height = sourceCanvas.height;
    const tempCtx = tempCanvas.getContext('2d');
    
    // Draw the highlight with yellow color
    tempCtx.fillStyle = 'rgba(255, 255, 0, 0.5)';
    tempCtx.globalCompositeOperation = 'source-over';
    tempCtx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);
    
    // Use the original drawing as a mask
    tempCtx.globalCompositeOperation = 'destination-in';
    tempCtx.drawImage(sourceCanvas, 0, 0);
    
    // Apply multiply blend mode to the target
    destCtx.globalCompositeOperation = 'multiply';
    destCtx.drawImage(tempCanvas, 0, 0);
    destCtx.globalCompositeOperation = 'source-over';
}
function resetAllStates() {
    // Clear PDF documents
    pdfDocs = [];
    
    // Clear all pages and elements
    allPages = [];
    textElements = [];
    whiteoutElements = [];
    imageElements = [];
    drawingElements = [];
    shapeElements = [];
    
    // Clear undo/redo stacks
    undoStack = [];
    redoStack = [];
    
    // Reset UI elements
    pdfList.innerHTML = '';
    thumbnailContainer.innerHTML = '';
    canvasContainer.innerHTML = '';
    
    // Reset modes and selections
    addTextMode = false;
    whiteoutMode = false;
    penMode = false;
    signatureMode = false;
    highlighterMode = false;
    isDrawing = false;
    isDragging = false;
    isResizing = false;
    selectedElement = null;
    currentDrawingElement = null;
    currentWhiteoutElement = null;
    shapePlacementMode = false;
    currentShapeType = null;
    
    // Destroy existing Sortable instance if it exists
    if (sortable) {
        sortable.destroy();
        sortable = null;
    }
    
    // Update button states
    updateButtonStates();
}

// Helper function to read file as data URL
function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

// Helper function to load image
function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

// Add event listener for the new button
document.getElementById('imageToPdfBtn').addEventListener('click', function() {
    handleImageToPdf();
});

  // Add this to your existing script section
  let deferredPrompt;
  const pwaInstallContainer = document.getElementById('pwaInstallContainer');
  const pwaInstallButton = document.getElementById('pwaInstallButton');

  // Check if the app is already installed
  function isAppInstalled() {
    return window.matchMedia('(display-mode: standalone)').matches || 
           window.navigator.standalone ||
           document.referrer.includes('android-app://');
  }

  // Show install prompt when button is clicked
  pwaInstallButton.addEventListener('click', async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        console.log('User accepted the install prompt');
        pwaInstallContainer.style.display = 'none';
      }
      deferredPrompt = null;
    }
  });

  // Listen for beforeinstallprompt event
  window.addEventListener('beforeinstallprompt', (e) => {
    if (!isAppInstalled()) {
      // Prevent the mini-infobar from appearing on mobile
      e.preventDefault();
      // Stash the event so it can be triggered later
      deferredPrompt = e;
      // Show the install button
      pwaInstallContainer.style.display = 'flex';
    }
  });

  // Hide install button if app is already installed
  window.addEventListener('load', () => {
    if (isAppInstalled()||localStorage.getItem('pwaInstalled') === 'true') {
      pwaInstallContainer.style.display = 'none';
    }
  });

  // Listen for appinstalled event
  window.addEventListener('appinstalled', () => {
    console.log('PWA was installed');
    pwaInstallContainer.style.display = 'none';
    deferredPrompt = null;
localStorage.setItem('pwaInstalled', 'true');
    // ✅ Send custom event to Firebase Analytics
    if (typeof gtag === 'function') {
      gtag('event', 'pwa_installed', {
        event_category: 'engagement',
        event_label: 'User installed PWA'
      });
    }
  });

  //notifications
function handleToolbarClick(action) {
    if (pdfDocs.length === 0) {
        showNotification('Please upload a PDF file first');
        return;
    }
    
    // If clicking any non-OCR button while in OCR mode, exit OCR mode
    if (ocrMode && action !== 'ocr') {
        toggleOCRMode(); // This will toggle it off
    }
    
    // Proceed with the original action
    switch(action) {
        case 'addText':
            toggleAddTextMode();
            break;
        case 'whiteout':
            toggleWhiteoutMode();
            break;
        case 'pen':
            togglePenMode();
            break;
        case 'signature':
            toggleSignatureMode();
            break;
        case 'highlighter':
            toggleHighlighterMode();
            break;
        case 'addShape':
            // For shape dropdown, we'll handle this differently
            break;
        case 'addSymbol':
            // For symbol dropdown, we'll handle this differently
            break;
        case 'ocr':
            toggleOCRMode();
            break;
        case 'undo':
            undo();
            break;
        case 'redo':
            redo();
            break;
        case 'delete':
            deleteSelected();
            break;
        case 'compress':
            compressPDF();
            break;
        case 'imageToPdf':
            handleImageToPdf();
            break;
        case 'download':
            downloadEditedPDF();
            break;
        case 'split':
            downloadAllPagesAsZip();
            break;
        case 'convertToImages':
            convertPDFToImages();
            break;
        case 'addPageNumbers':
            addPageNumbers();
            break;
        default:
            console.log('Unknown toolbar action:', action);
    }
}


// Add this function to show notifications
function showNotification(message) {
    // Create notification element
    const notification = document.createElement('div');
    notification.className = 'custom-notification';
    notification.textContent = message;
    
    // Style the notification (inline styles to avoid CSS changes)
    notification.style.position = 'fixed';
    notification.style.bottom = '20px';
    notification.style.left = '20px';
    notification.style.backgroundColor = '#01796f';
    notification.style.color = 'white';
    notification.style.padding = '12px 20px';
    notification.style.borderRadius = '5px';
    notification.style.boxShadow = '0 4px 12px rgba(0,0,0,0.15)';
    notification.style.zIndex = '1000';
    //notification.style.animation = 'slideIn 0.3s ease-out';
    
    // Add to document
    document.body.appendChild(notification);
    
    // Auto-remove after 3 seconds
    setTimeout(() => {
        notification.style.animation = 'slideOut 0.3s ease-out';
        setTimeout(() => {
            document.body.removeChild(notification);
        }, 300);
    }, 3000);
}

// Add animation styles dynamically
const style = document.createElement('style');
style.textContent = `
    @keyframes slideIn {
        from { transform: translateY(-20px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
    }
    @keyframes slideOut {
        from { transform: translateY(0); opacity: 1; }
        to { transform: translateY(-20px); opacity: 0; }
    }
`;

document.head.appendChild(style);

// Modify your existing toolbar button event handlers to use handleToolbarClick
// Example for add text button:
document.getElementById('addTextBtn').onclick = function() {
    handleToolbarClick('addText');
};

// Example for whiteout button:
document.getElementById('whiteoutBtn').onclick = function() {
    handleToolbarClick('whiteout');
};

// Example for pen button:
document.getElementById('penBtn').onclick = function() {
    handleToolbarClick('pen');
};

// Example for signature button:
document.getElementById('signatureBtn').onclick = function() {
    handleToolbarClick('signature');
};

// Example for highlighter button:
document.getElementById('highlighterBtn').onclick = function() {
    handleToolbarClick('highlighter');
};

// Example for undo button:
document.querySelector('.toolbar-btn[title="Undo"]').onclick = function() {
    handleToolbarClick('undo');
};

// Example for redo button:
document.querySelector('.toolbar-btn[title="Redo"]').onclick = function() {
    handleToolbarClick('redo');
};

// Example for delete button:
document.querySelector('.toolbar-btn[title="Delete"]').onclick = function() {
    handleToolbarClick('delete');
};

// Example for compress button:
document.getElementById('compressBtn').onclick = function() {
    handleToolbarClick('compress');
};

// Example for image to PDF button:
document.getElementById('imageToPdfBtn').onclick = function() {
    handleToolbarClick('imageToPdf');
};
// Both buttons should use handleToolbarClick
document.querySelectorAll('.btn-primary.btn-sm').forEach(btn => {
    btn.onclick = function() {
        handleToolbarClick('download');
    };
});
// Example for download (merge) button:
document.querySelector('.btn-primary.btn-sm').onclick = function() {
    handleToolbarClick('download');
};

// Example for split button:
document.querySelector('.btn-success.btn-sm').onclick = function() {
    handleToolbarClick('split');
};
// Example for page numbers button:
document.getElementById('addPageNumberBtn').onclick = function() {
    handleToolbarClick('addPageNumbers');
};

// For dropdown items (shapes and symbols), you'll need to modify their click handlers similarly
// Example for shape dropdown items:
// Shape dropdown items
document.addEventListener('click', function(e) {
    if (e.target.closest('#shapeDropdown + .dropdown-menu .dropdown-item')) {
        e.preventDefault();
        if (pdfDocs.length === 0) {
            showNotification('Please upload a PDF file first');
            return;
        }
        
        const shapeType = e.target.getAttribute('onclick').match(/addShape\('([^']+)'/)[1];
        addShape(shapeType);
    }
});

// Example for symbols dropdown items:
// Symbols dropdown items
document.addEventListener('click', function(e) {
    if (e.target.closest('#symbolsDropdown + .dropdown-menu .dropdown-item')) {
        e.preventDefault();
        if (pdfDocs.length === 0) {
            showNotification('Please upload a PDF file first');
            return;
        }
        
        // Extract symbol type and character from the onclick attribute
        const onclickContent = e.target.getAttribute('onclick');
        const matches = onclickContent.match(/addSymbol\('([^']+)',\s*'([^']+)'/);
        if (matches && matches.length === 3) {
            const symbolType = matches[1];
            const symbolChar = matches[2];
            addSymbol(symbolType, symbolChar);
        }
    }
});
let blankPageCounter = 1;
// Show page size options dropdown
// Update the showAddPageOptions function
function showAddPageOptions() {
    const dropdown = document.getElementById('pageSizeDropdown');
    
    if (pdfDocs.length === 0) {
        // If no PDF is loaded, directly add an A4 page (default behavior)
       dropdown.style.display = 'block';
        dropdown.style.position = 'absolute';
        
        const btnRect = document.getElementById('addPageBtn').getBoundingClientRect();
        dropdown.style.left = `${btnRect.left}px`;
        dropdown.style.top = `${btnRect.bottom}px`;
    } else {
        // Show dropdown with page size options
        dropdown.style.display = 'block';
        dropdown.style.position = 'absolute';
        
        const btnRect = document.getElementById('addPageBtn').getBoundingClientRect();
        dropdown.style.left = `${btnRect.left}px`;
        dropdown.style.top = `${btnRect.bottom}px`;
    }
}

// Close dropdown when clicking elsewhere
document.addEventListener('click', function(e) {
    const dropdown = document.getElementById('pageSizeDropdown');
    if (!e.target.closest('#addPageBtn') && !e.target.closest('#pageSizeDropdown') && dropdown.style.display === 'block') {
        dropdown.style.display = 'none';
    }
});

// Add blank page with standard size
async function addBlankPage(size) {
    showLoader();
    const dropdown = document.getElementById('pageSizeDropdown');
    if (dropdown) dropdown.style.display = 'none';
    
    try {
        const { PDFDocument } = PDFLib;
        
        // Convert mm to points (1 mm = 2.83465 points)
        let width, height;
        switch(size) {
            case 'A4':
                width = 210 * 2.83465;
                height = 297 * 2.83465;
                break;
            case 'Letter':
                width = 216 * 2.83465;
                height = 279 * 2.83465;
                break;
            case 'Legal':
                width = 216 * 2.83465;
                height = 356 * 2.83465;
                break;
            case 'A3':
                width = 297 * 2.83465;
                height = 420 * 2.83465;
                break;
            case 'Custom':
                // Show custom size modal
                const modalElement = document.getElementById('customPageSizeModal');
                if (modalElement) {
                    const modal = new bootstrap.Modal(modalElement);
                    modal.show();
                }
                return;
            default:
                width = 210 * 2.83465;
                height = 297 * 2.83465;
        }
        
        if (pdfDocs.length === 0) {
            // Create new PDF document if none exists
            const pdfDoc = await PDFDocument.create();
            pdfDoc.addPage([width, height]);
            
            const pdfBytes = await pdfDoc.save();
            const blob = new Blob([pdfBytes], { type: 'application/pdf' });
            const file = new File([blob], `Blank_Page_${blankPageCounter++}.pdf`, { type: 'application/pdf' });
            
            // Add to file input and load
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            const pdfUpload = document.getElementById('pdfUpload');
            if (pdfUpload) pdfUpload.files = dataTransfer.files;
            await loadPDF();
        } else {
            // Temporarily disable Sortable to prevent errors
            if (sortable) {
                sortable.option("disabled", true);
            }
            
            // For existing PDFs
            const originalPdfBytes = await pdfDocs[0].pdf.getData();
            const pdfDoc = await PDFDocument.load(originalPdfBytes);
            
            // Add the new blank page
            pdfDoc.addPage([width, height]);
            
            // Save the modified PDF
            const pdfBytes = await pdfDoc.save();
            const blob = new Blob([pdfBytes], { type: 'application/pdf' });
            const file = new File([blob], pdfDocs[0].file.name, { type: 'application/pdf' });
            
            // Update the PDF in our pdfDocs array
            pdfDocs[0].file = file;
            const newPdf = await pdfjsLib.getDocument(URL.createObjectURL(blob)).promise;
            pdfDocs[0].pdf = newPdf;
            
            // Get current page count before adding
            const currentPageCount = allPages.length;
            
            // Add new page to allPages array
            allPages.push({
                id: nextPageId++,
                pdfIndex: 0,
                pageNum: newPdf.numPages, // Use the new total page count
                rotation: 0
            });
            
            // Render just the new page instead of reloading everything
            await renderPage(0, newPdf.numPages, currentPageCount, 0);
            await renderThumbnail(0, newPdf.numPages, currentPageCount, 0, nextPageId-1);
            
            // Re-enable Sortable with the new page
            if (sortable) {
                sortable.option("disabled", false);
            } else {
                initializeSortable();
            }
            
            // Update thumbnail arrows
            updateThumbnailArrows();
        }
    } catch (error) {
        console.error('Error adding blank page:', error);
        showNotification('Failed to add blank page');
    } finally {
        hideLoader();
    }
}

// Add custom sized blank page
async function addCustomBlankPage() {
    showLoader();
    const modal = bootstrap.Modal.getInstance(document.getElementById('customPageSizeModal'));
    modal.hide();
    
    try {
        const width = parseFloat(document.getElementById('customPageWidth').value) * 2.83465;
        const height = parseFloat(document.getElementById('customPageHeight').value) * 2.83465;
        const orientation = document.getElementById('customPageOrientation').value;
        
        const finalWidth = orientation === 'landscape' ? Math.max(width, height) : Math.min(width, height);
        const finalHeight = orientation === 'landscape' ? Math.min(width, height) : Math.max(width, height);
        
        // Save current scroll position
        const currentScroll = canvasContainer.scrollTop;
        
        const { PDFDocument } = PDFLib;
        
        if (pdfDocs.length === 0) {
            // Create new PDF document if none exists
            const pdfDoc = await PDFDocument.create();
            pdfDoc.addPage([finalWidth, finalHeight]);
            
            const pdfBytes = await pdfDoc.save();
            const blob = new Blob([pdfBytes], { type: 'application/pdf' });
            const file = new File([blob], `Blank_Page_${blankPageCounter++}.pdf`, { type: 'application/pdf' });
            
            // Add to file input and load
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            document.getElementById('pdfUpload').files = dataTransfer.files;
            await loadPDF();
        } else {
            // Temporarily disable Sortable to prevent errors
            if (sortable) {
                sortable.option("disabled", true);
            }
            
            // For existing PDFs
            const originalPdfBytes = await pdfDocs[0].pdf.getData();
            const pdfDoc = await PDFDocument.load(originalPdfBytes);
            
            // Add the new blank page
            pdfDoc.addPage([finalWidth, finalHeight]);
            
            // Save the modified PDF
            const pdfBytes = await pdfDoc.save();
            const blob = new Blob([pdfBytes], { type: 'application/pdf' });
            const file = new File([blob], pdfDocs[0].file.name, { type: 'application/pdf' });
            
            // Update the PDF in our pdfDocs array
            pdfDocs[0].file = file;
            const newPdf = await pdfjsLib.getDocument(URL.createObjectURL(blob)).promise;
            pdfDocs[0].pdf = newPdf;
            
            // Get current page count before adding
            const currentPageCount = allPages.length;
            
            // Add new page to allPages array
            allPages.push({
                id: nextPageId++,
                pdfIndex: 0,
                pageNum: newPdf.numPages,
                rotation: 0
            });
            
            // Create viewport for the new page
            const scale = window.innerWidth < 768 ? 1 : 1.5;
            pageViewports[currentPageCount] = {
                width: finalWidth,
                height: finalHeight,
                scale: scale
            };
            
            // Render just the new page instead of reloading everything
            await renderPage(0, newPdf.numPages, currentPageCount, 0);
            await renderThumbnail(0, newPdf.numPages, currentPageCount, 0, nextPageId-1);
            
            // Update canvas dimensions
            const canvas = canvases[currentPageCount];
            if (canvas) {
                canvas.width = finalWidth * scale;
                canvas.height = finalHeight * scale;
            }
            
            // Update page container dimensions
            const pageContainer = canvasContainer.children[currentPageCount];
            if (pageContainer) {
                pageContainer.style.width = `${finalWidth * scale}px`;
                pageContainer.style.height = `${finalHeight * scale}px`;
            }
            
            // Re-enable Sortable with the new page
            if (sortable) {
                sortable.option("disabled", false);
            } else {
                initializeSortable();
            }
            
            // Restore scroll position
            canvasContainer.scrollTop = currentScroll;
            
            // Update thumbnail arrows
            updateThumbnailArrows();
        }
    } catch (error) {
        console.error('Error adding custom blank page:', error);
        showNotification('Failed to add custom blank page');
    } finally {
        hideLoader();
    }
}
document.addEventListener('DOMContentLoaded', () => {
    const modalElement = document.getElementById('customPageSizeModal');
    if (modalElement) {
        modalElement.addEventListener('hidden.bs.modal', () => {
            document.body.style.overflow = ''; // Reset scroll
        });
    }
});
async function duplicateSelectedPage() {
    // Get the selected thumbnail (if any)
    const selectedThumbnail = document.querySelector('.thumbnail-item.selected');
    
    if (!selectedThumbnail) {
        showNotification('Please select a page from thumbnail to duplicate first');
        return;
    }
    
    const pageId = parseInt(selectedThumbnail.dataset.pageId);
    const pageIndex = allPages.findIndex(p => p.id === pageId);
    
    if (pageIndex === -1) {
        showNotification('Could not find selected page');
        return;
    }
    
    showLoader();
    
    try {
        const pageInfo = allPages[pageIndex];
        const pdfDoc = pdfDocs[pageInfo.pdfIndex];
        
        // Create a new page object with a new ID
        const newPage = {
            id: nextPageId++,
            pdfIndex: pageInfo.pdfIndex,
            pageNum: pageInfo.pageNum,
            rotation: pageInfo.rotation
        };
        
        // Insert the duplicate at the end of the document
        allPages.push(newPage);
        
        // Temporarily disable Sortable to prevent issues during update
        if (sortable) {
            sortable.option("disabled", true);
        }
        
        // Render just the new page instead of reloading everything
        const newDisplayIndex = allPages.length - 1;
        await renderPage(newPage.pdfIndex, newPage.pageNum, newDisplayIndex, newPage.rotation);
        await renderThumbnail(newPage.pdfIndex, newPage.pageNum, newDisplayIndex, newPage.rotation, newPage.id);
        
        // Update display indices for all elements
        updateDisplayIndices();
        
        // Re-enable Sortable with the new page
        if (sortable) {
            sortable.option("disabled", false);
        }
        
        // Update thumbnail arrows
        updateThumbnailArrows();
        
        showNotification('Page duplicated successfully and added to the last position');
    } catch (error) {
        console.error('Error duplicating page:', error);
        showNotification('Failed to duplicate page');
        
        // If something went wrong, restore the original state
        if (sortable) {
            sortable.option("disabled", false);
        }
    } finally {
        hideLoader();
    }
}


function selectPageById(pageId) {
    // Deselect all thumbnails
    document.querySelectorAll('.thumbnail-item').forEach(thumb => {
        thumb.classList.remove('selected');
    });
    
    // Select the new thumbnail
    const newThumbnail = document.querySelector(`.thumbnail-item[data-page-id="${pageId}"]`);
    if (newThumbnail) {
        newThumbnail.classList.add('selected');
        
        // Scroll to the new thumbnail
        newThumbnail.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
            inline: 'center'
        });
    }
    
    // Find and scroll to the corresponding canvas
    const displayIndex = allPages.findIndex(p => p.id === pageId);
    if (displayIndex !== -1 && displayIndex < canvasContainer.children.length) {
        canvasContainer.children[displayIndex].scrollIntoView({
            behavior: 'smooth',
            block: 'center'
        });
    }
}
