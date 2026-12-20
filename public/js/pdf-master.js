// pdf-master.js
class PDFMaster {
    constructor() {
        this.document = null;
        this.pages = [];
        this.metadata = {};
        this.fonts = new Map();
        this.images = new Map();
        this.annotations = [];
    }

    // Core PDF parsing with enhanced element detection
    async parsePDF(fileOrBuffer) {
        try {
            const pdf = await this._loadPDF(fileOrBuffer);
            this.document = pdf;
            await this._extractAllElements(pdf);
            return this.getDocumentStructure();
        } catch (error) {
            throw new Error(`PDF parsing failed: ${error.message}`);
        }
    }

    // Enhanced element extraction
    async _extractAllElements(pdf) {
        const numPages = pdf.numPages;
        
        for (let i = 1; i <= numPages; i++) {
            const page = await pdf.getPage(i);
            const pageData = {
                number: i,
                elements: [],
                dimensions: page.getViewport({ scale: 1.0 }),
                content: await this._extractPageContent(page)
            };
            
            // Extract all element types
            pageData.elements = await Promise.all([
                this._extractTextElements(page),
                this._extractImages(page),
                this._extractShapes(page),
                this._extractAnnotations(page),
                this._extractFormFields(page)
            ]).then(results => results.flat());

            this.pages.push(pageData);
        }

        await this._extractMetadata(pdf);
        await this._extractFonts(pdf);
    }

    // Advanced text extraction with formatting
    async _extractTextElements(page) {
        const textContent = await page.getTextContent();
        const elements = [];
        
        textContent.items.forEach((item, index) => {
            const textElement = {
                type: 'text',
                id: `text_${page.pageNumber}_${index}`,
                content: item.str,
                style: {
                    font: item.fontName,
                    size: item.height,
                    color: this._extractColor(item),
                    bold: this._isBoldFont(item.fontName),
                    italic: this._isItalicFont(item.fontName),
                    underline: false // Will be detected separately
                },
                position: {
                    x: item.transform[4],
                    y: item.transform[5],
                    width: item.width,
                    height: item.height
                },
                rotation: this._extractRotation(item.transform),
                boundingBox: item.transform
            };
            
            elements.push(textElement);
        });

        return elements;
    }

    // Image extraction with preservation
    async _extractImages(page) {
        const operatorList = await page.getOperatorList();
        const images = [];
        
        for (let i = 0; i < operatorList.fnArray.length; i++) {
            if (operatorList.fnArray[i] === OPS.paintImageXObject) {
                const imageKey = operatorList.argsArray[i][0];
                const image = await this._extractImageData(page, imageKey);
                
                if (image) {
                    images.push({
                        type: 'image',
                        id: `img_${page.pageNumber}_${images.length}`,
                        data: image.data,
                        format: image.format,
                        position: this._calculateImagePosition(operatorList, i),
                        dimensions: { width: image.width, height: image.height },
                        compression: image.compression
                    });
                }
            }
        }
        
        return images;
    }

    // Shape and vector graphics extraction
    async _extractShapes(page) {
        const shapes = [];
        const operatorList = await page.getOperatorList();
        
        // Extract paths, rectangles, circles, etc.
        let currentPath = null;
        
        for (let i = 0; i < operatorList.fnArray.length; i++) {
            const op = operatorList.fnArray[i];
            const args = operatorList.argsArray[i];
            
            switch (op) {
                case OPS.moveTo:
                    currentPath = { type: 'path', points: [] };
                    currentPath.points.push({ x: args[0], y: args[1], type: 'move' });
                    break;
                    
                case OPS.lineTo:
                    if (currentPath) {
                        currentPath.points.push({ x: args[0], y: args[1], type: 'line' });
                    }
                    break;
                    
                case OPS.rectangle:
                    shapes.push({
                        type: 'rectangle',
                        id: `rect_${page.pageNumber}_${shapes.length}`,
                        x: args[0], y: args[1],
                        width: args[2], height: args[3],
                        fill: this._extractCurrentFill(),
                        stroke: this._extractCurrentStroke()
                    });
                    break;
                    
                case OPS.stroke:
                case OPS.fill:
                    if (currentPath) {
                        currentPath.id = `path_${page.pageNumber}_${shapes.length}`;
                        currentPath.fill = (op === OPS.fill) ? this._extractCurrentFill() : null;
                        currentPath.stroke = (op === OPS.stroke) ? this._extractCurrentStroke() : null;
                        shapes.push(currentPath);
                        currentPath = null;
                    }
                    break;
            }
        }
        
        return shapes;
    }

    // Form field extraction
    async _extractFormFields(page) {
        const annotations = await page.getAnnotations();
        const formFields = [];
        
        annotations.forEach(annotation => {
            if (this._isFormField(annotation)) {
                formFields.push({
                    type: 'form_field',
                    fieldType: annotation.fieldType,
                    id: annotation.id,
                    name: annotation.fieldName,
                    value: annotation.value || '',
                    rect: annotation.rect,
                    options: annotation.options || [],
                    required: annotation.required || false,
                    readOnly: annotation.readOnly || false
                });
            }
        });
        
        return formFields;
    }
}

// Enhanced editing capabilities
class PDFEditor extends PDFMaster {
    constructor() {
        super();
        this.editHistory = [];
        this.currentVersion = 0;
    }

    // Text editing with formatting preservation
    editText(elementId, newText, styleOverrides = {}) {
        const element = this._findElement(elementId);
        if (!element || element.type !== 'text') {
            throw new Error('Text element not found');
        }

        this._saveToHistory();
        
        element.content = newText;
        element.style = { ...element.style, ...styleOverrides };
        element.modified = true;
        
        return this._reflowText(element);
    }

    // Image replacement and manipulation
    replaceImage(elementId, newImageData, options = {}) {
        const element = this._findElement(elementId);
        if (!element || element.type !== 'image') {
            throw new Error('Image element not found');
        }

        this._saveToHistory();
        
        // Handle different image formats
        const processedImage = this._processImage(newImageData, {
            maintainAspectRatio: options.maintainAspectRatio ?? true,
            maxDimensions: options.maxDimensions || element.dimensions,
            compression: options.compression || 'auto'
        });

        element.data = processedImage.data;
        element.format = processedImage.format;
        element.dimensions = processedImage.dimensions;
        element.modified = true;

        return element;
    }

    // Add new elements
    addText(pageNumber, text, position, style = {}) {
        const page = this.pages[pageNumber - 1];
        if (!page) throw new Error('Page not found');

        this._saveToHistory();

        const textElement = {
            type: 'text',
            id: `new_text_${Date.now()}`,
            content: text,
            style: this._getDefaultTextStyle(style),
            position: position,
            rotation: 0,
            boundingBox: this._calculateTextBoundingBox(text, style, position),
            isNew: true
        };

        page.elements.push(textElement);
        return textElement;
    }

    addImage(pageNumber, imageData, position, dimensions) {
        const page = this.pages[pageNumber - 1];
        if (!page) throw new Error('Page not found');

        this._saveToHistory();

        const imageElement = {
            type: 'image',
            id: `new_image_${Date.now()}`,
            data: imageData,
            format: this._detectImageFormat(imageData),
            position: position,
            dimensions: dimensions,
            isNew: true
        };

        page.elements.push(imageElement);
        return imageElement;
    }

    // Page manipulation
    addPage(template = 'A4', position = 'end') {
        this._saveToHistory();

        const newPage = {
            number: this.pages.length + 1,
            elements: [],
            dimensions: this._getPageDimensions(template),
            isNew: true
        };

        if (position === 'start') {
            this.pages.unshift(newPage);
            this._renumberPages();
        } else {
            this.pages.push(newPage);
        }

        return newPage;
    }

    deletePage(pageNumber) {
        if (this.pages.length <= 1) {
            throw new Error('Cannot delete the only page');
        }

        this._saveToHistory();
        this.pages.splice(pageNumber - 1, 1);
        this._renumberPages();
    }

    // Advanced export functionality
    async exportAsPDF(options = {}) {
        const {
            preserveEditing = true,
            optimize = true,
            compression = 'medium',
            metadata = {}
        } = options;

        const pdfDoc = await PDFLib.PDFDocument.create();
        
        // Copy existing pages or create new ones
        for (const pageData of this.pages) {
            const page = pdfDoc.addPage([
                pageData.dimensions.width,
                pageData.dimensions.height
            ]);

            await this._renderPageToPDF(page, pageData, pdfDoc);
        }

        // Set metadata
        const finalMetadata = { ...this.metadata, ...metadata };
        pdfDoc.setTitle(finalMetadata.title || 'Edited PDF');
        pdfDoc.setAuthor(finalMetadata.author || '');
        pdfDoc.setSubject(finalMetadata.subject || '');
        pdfDoc.setKeywords(finalMetadata.keywords || []);
        pdfDoc.setProducer('PDF Master Library');
        pdfDoc.setCreator(finalMetadata.creator || '');

        // Apply optimization if requested
        if (optimize) {
            await this._optimizePDF(pdfDoc, compression);
        }

        const pdfBytes = await pdfDoc.save();
        return new Blob([pdfBytes], { type: 'application/pdf' });
    }

    async exportAsWord() {
        // Convert to DOCX format
        const docxContent = this._convertToDOCX();
        return new Blob([docxContent], { 
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' 
        });
    }

    async exportAsHTML() {
        // Convert to editable HTML
        const htmlContent = this._convertToHTML();
        return new Blob([htmlContent], { type: 'text/html' });
    }
}

// Advanced utility functions
class PDFUtils extends PDFEditor {
    // OCR integration for scanned PDFs
    async enableOCR(engine = 'tesseract') {
        this.ocrEngine = engine;
        return this._initializeOCR();
    }

    async extractTextWithOCR(pageNumber) {
        if (!this.ocrEngine) {
            throw new Error('OCR not enabled. Call enableOCR() first.');
        }

        const page = this.pages[pageNumber - 1];
        const imageData = await this._renderPageAsImage(page);
        const ocrResult = await this._performOCR(imageData);
        
        return this._integrateOCRResults(page, ocrResult);
    }

    // Digital signature support
    async addDigitalSignature(signatureImage, position, certificate) {
        const signature = {
            type: 'signature',
            image: signatureImage,
            position: position,
            certificate: certificate,
            timestamp: new Date(),
            verified: false
        };

        this.signatures = this.signatures || [];
        this.signatures.push(signature);

        return this._applySignatureToPDF(signature);
    }

    // Form field management
    updateFormField(fieldId, value) {
        const field = this._findFormField(fieldId);
        if (!field) throw new Error('Form field not found');

        field.value = value;
        field.modified = true;

        // Validate field based on type
        return this._validateFormField(field);
    }

    // Advanced search and replace
    advancedSearch(searchConfig) {
        const {
            text,
            caseSensitive = false,
            wholeWord = false,
            regex = false,
            includeMetadata = true
        } = searchConfig;

        const results = [];

        this.pages.forEach((page, pageIndex) => {
            page.elements.forEach(element => {
                if (element.type === 'text') {
                    const matches = this._findTextMatches(
                        element.content, 
                        text, 
                        { caseSensitive, wholeWord, regex }
                    );
                    
                    if (matches.length > 0) {
                        results.push({
                            page: pageIndex + 1,
                            element: element,
                            matches: matches
                        });
                    }
                }
            });
        });

        return results;
    }

    // Batch operations
    batchUpdate(updates) {
        this._saveToHistory();

        updates.forEach(update => {
            switch (update.type) {
                case 'text':
                    this.editText(update.elementId, update.content, update.style);
                    break;
                case 'image':
                    this.replaceImage(update.elementId, update.imageData, update.options);
                    break;
                case 'style':
                    this.applyStyle(update.elementIds, update.style);
                    break;
            }
        });

        return this.getDocumentStructure();
    }
}

// Main export
const PDFMasterLibrary = {
    PDFMaster,
    PDFEditor,
    PDFUtils,
    
    // Factory methods
    async create() {
        return new PDFUtils();
    },

    async loadPDF(source) {
        const pdfMaster = new PDFUtils();
        await pdfMaster.parsePDF(source);
        return pdfMaster;
    },

    // Utility functions
    utils: {
        compressPDF: async (pdfBlob, options) => {
            // Advanced PDF compression
        },
        
        mergePDFs: async (pdfBlobs) => {
            // Merge multiple PDFs
        },
        
        splitPDF: async (pdfBlob, ranges) => {
            // Split PDF by pages
        },
        
        protectPDF: async (pdfBlob, password, permissions) => {
            // Add password protection
        }
    }
};

export default PDFMasterLibrary;