/*globals driver, assert */
describe('neural networks', function() {
    this.timeout(120000);

    // classes and constants declared with class/const are not properties of
    // the client's window, so look them up by name
    const lookup = name => driver.globals().eval(name);
    let GradValue, NNAutograd, NeuralNetwork, NNWorkspace, NNNodeDefinition;
    let Process, List, SnapActions;

    const ide = () => driver.ide();
    const workspace = () => ide().stage.nnWorkspace;
    const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
    const assertClose = (actual, expected, eps, msg) => assert(
        close(actual, expected, eps),
        `${msg || 'value'}: expected ${expected} but found ${actual}`
    );

    // a fresh set of networks containing only the given one
    function useNetwork(network) {
        const stage = ide().stage;
        stage.nnWorkspace = new NNWorkspace();
        stage.nnWorkspace.networks = [network];
        return network;
    }

    // inputs -> hidden layer -> one output, fully connected
    //
    // There is no bias node: a network which needs biases gets one more
    // input (the last one), which is connected to the hidden nodes and the
    // output and is always given a 1.
    function layered(name, inputCount, hiddenCount, hiddenType, definition, withBias) {
        const network = new NeuralNetwork(name),
            inputs = [],
            hidden = [];

        for (let i = 0; i < inputCount; i++) {
            inputs.push(network.addNode('input'));
        }
        const one = withBias ? network.addNode('input') : null;
        for (let i = 0; i < hiddenCount; i++) {
            hidden.push(network.addNode(hiddenType, null, definition));
        }
        const output = network.addNode('output');
        inputs.concat(one || []).forEach(from =>
            hidden.forEach(to => network.addEdge(from.id, to.id))
        );
        hidden.concat(one || []).forEach(from =>
            network.addEdge(from.id, output.id)
        );
        return network;
    }

    // Run a script (given as XML) on the current sprite. Resolves with the
    // value of its final "report" block and rejects with the text of the
    // error bubble if the script fails.
    async function run(xml, maxWait = 60000) {
        const {SpeechBubbleMorph} = driver.globals(),
            world = driver.world(),
            sprite = ide().currentSprite,
            threads = ide().stage.threads,
            block = SnapActions.deserializeBlock(xml, sprite),
            popBubble = () => {
                const bubble = world.children
                    .find(child => child instanceof SpeechBubbleMorph);
                if (bubble) {
                    bubble.destroy();
                }
                return bubble;
            };

        let failed = false;

        sprite.scripts.add(block);
        // started as if clicked, so that "report" yields the result
        const proc = threads.startProcess(block, sprite, false, false, null, true);
        try {
            await driver.expect(
                () => proc.errorFlag || !threads.processes.includes(proc),
                'script timed out',
                {maxWait}
            );
        } finally {
            failed = proc.errorFlag;
            proc.stop();
            block.destroy();
        }
        const bubble = popBubble();
        if (failed) {
            throw new Error(bubble ? bubble.contents.text : 'error');
        }
        return proc.homeContext.inputs[0];
    }

    async function errorOf(xml) {
        try {
            await run(xml);
        } catch (err) {
            return err.message;
        }
        return null;
    }

    const report = expression =>
        `<script><block s="doReport">${expression}</block></script>`;
    const list = (...items) => '<block s="reportNewList"><list>' +
        items.map(item => typeof item === 'string' && item[0] === '<' ?
            item : `<l>${item}</l>`).join('') +
        '</list></block>';
    const getVar = name => `<block var="${name}"/>`;
    const forward = (name, ...inputs) =>
        `<block s="reportNNForward"><l>${name}</l>${list(...inputs)}</block>`;
    const item = (index, of) =>
        `<block s="reportListItem"><l>${index}</l>${of}</block>`;

    // The reference training script of the design document (inside "warp").
    // The third input of the network is the constant 1 its biases hang on.
    const trainingScript = (name, steps) => `<script>
        <block s="doDeclareVariables"><list>
            <l>data</l><l>rate</l><l>loss</l><l>out</l>
        </list></block>
        <block s="doSetVar"><l>data</l>${list(
            list(0, 0, 0), list(0, 1, 1), list(1, 0, 1), list(1, 1, 0)
        )}</block>
        <block s="doSetVar"><l>rate</l><l>0.1</l></block>
        <block s="doWarp"><script>
        <block s="doRepeat"><l>${steps}</l><script>
            <block s="doSetVar"><l>loss</l><l>0</l></block>
            <block s="doForEach"><l>row</l>${getVar('data')}<script>
                <block s="doSetVar"><l>out</l>${item(1, forward(
                    name, item(1, getVar('row')), item(2, getVar('row')), 1
                ))}</block>
                <block s="doChangeVar"><l>loss</l><block s="reportPower">
                    <block s="reportDifference">
                        ${getVar('out')}${item(3, getVar('row'))}
                    </block><l>2</l>
                </block></block>
            </script></block>
            <block s="doNNBackward">${getVar('loss')}</block>
            <block s="doSetNNWeights"><l>${name}</l>
                <block s="reportDifference">
                    <block s="reportNNWeights"><l>${name}</l></block>
                    <block s="reportVariadicProduct"><list>
                        ${getVar('rate')}
                        <block s="reportNNGradients"><l>${name}</l></block>
                    </list></block>
                </block>
            </block>
        </script></block>
        </script></block>
        <block s="doReport">${getVar('loss')}</block>
    </script>`;

    function newDefinition(name, script) {
        const serializer = SnapActions.serializer,
            stage = ide().stage;

        serializer.project = ide();
        const definition = stage.nnWorkspace.addDefinition(
            serializer.newNNNodeDefinition(name, stage, script)
        );
        SnapActions.loadCustomBlocks([definition.definition], stage);
        return definition;
    }

    before(async () => {
        await driver.reset();
        ({Process, List, SnapActions} = driver.globals());
        GradValue = lookup('GradValue');
        NNAutograd = lookup('NNAutograd');
        NeuralNetwork = lookup('NeuralNetwork');
        NNWorkspace = lookup('NNWorkspace');
        NNNodeDefinition = lookup('NNNodeDefinition');

        // the tab is hidden until turned on in the settings menu: on for
        // these tests, and as it was afterwards (without saving the setting)
        const {MorphicPreferences} = driver.globals();
        wasShown = MorphicPreferences.showNNTab;
        if (!wasShown) {
            MorphicPreferences.showNNTab = true;
            ide().refreshIDE();
        }
    });
    let wasShown;

    after(() => {
        const {MorphicPreferences} = driver.globals();
        if (!wasShown) {
            MorphicPreferences.showNNTab = false;
            ide().refreshIDE();
        }
    });

    afterEach(() => {
        ide().stage.nnWorkspace = new NNWorkspace();
    });

    describe('autograd', function() {
        let proc;
        const leaf = weight => {
            const edge = {weight, grad: 0};
            return NNAutograd.leaf(edge);
        };

        // (option inputs are passed as plain strings here, because an
        // array made in the test window is not an Array to the client)
        before(() => proc = new Process());

        it('should compute the hand-computed case', function() {
            // Input 2 -> edge 0.5 -> Output, loss = (out - 3)^2
            const network = new NeuralNetwork('hand'),
                input = network.addNode('input'),
                output = network.addNode('output');

            network.addEdge(input.id, output.id, 0.5);
            const [out] = network.forward([2]),
                loss = proc.reportPower(proc.reportDifference(out, 3), 2);

            network.resetGradients();
            NNAutograd.backward(loss);
            assert.equal(+out, 1);
            assert.equal(+loss, 4);
            assert.equal(network.gradients()[0], -8);
        });

        it('should match finite differences for every patched primitive', function() {
            const monadic = name => x => proc.reportMonadic(name, x),
                positive = x => proc.reportSum(monadic('abs')(x), 1),
                // losses built from each patched primitive
                losses = {
                    sum: (a, b) => proc.reportSum(a, b),
                    'variadic sum': (a, b) =>
                        proc.reportVariadicSum(new List([a, b, 2, a])),
                    difference: (a, b) => proc.reportDifference(a, b),
                    product: (a, b) => proc.reportProduct(a, b),
                    'variadic product': (a, b) =>
                        proc.reportVariadicProduct(new List([a, 3, b])),
                    quotient: (a, b) => proc.reportQuotient(a, positive(b)),
                    'power (tracked base)': a => proc.reportPower(a, 3),
                    'power (tracked exponent)': (a, b) =>
                        proc.reportPower(positive(a), b),
                    min: (a, b) => proc.reportMin(a, proc.reportProduct(b, 2)),
                    max: (a, b) => proc.reportMax(a, proc.reportProduct(b, 2)),
                    'variadic max': (a, b) =>
                        proc.reportVariadicMax(new List([a, b, 0])),
                    neg: a => monadic('neg')(a),
                    abs: a => monadic('abs')(a),
                    sqrt: a => monadic('sqrt')(positive(a)),
                    ln: a => monadic('ln')(positive(a)),
                    'e^': a => monadic('e^')(a),
                    sin: a => monadic('sin')(proc.reportProduct(a, 50)),
                    cos: a => monadic('cos')(proc.reportProduct(a, 50)),
                    'list math': (a, b) => proc.reportVariadicSum(
                        proc.reportPower(
                            proc.reportDifference(new List([a, b, 1]), 0.5),
                            2
                        )
                    ),
                    sigmoid: a => proc.reportQuotient(
                        1,
                        proc.reportSum(1, monadic('e^')(monadic('neg')(a)))
                    )
                },
                eps = 1e-5;

            for (let trial = 0; trial < 3; trial++) {
                const hiddenType = ['sigmoid', 'sum', 'relu'][trial],
                    network = layered('check', 2, 3, hiddenType),
                    inputs = [Math.random() * 2 - 1, Math.random() * 2 - 1],
                    evaluate = loss => {
                        const [out] = network.forward(inputs),
                            other = proc.reportProduct(out, out);
                        return loss(out, proc.reportSum(other, 0.3));
                    };

                Object.keys(losses).forEach(name => {
                    network.resetGradients();
                    NNAutograd.backward(evaluate(losses[name]));
                    const analytic = network.gradients(),
                        weights = network.weights();

                    weights.forEach((weight, i) => {
                        const nudged = delta => {
                            const copy = weights.slice();
                            copy[i] = weight + delta;
                            network.setWeights(copy);
                            return +evaluate(losses[name]);
                        };
                        const numeric = (nudged(eps) - nudged(-eps)) / (2 * eps),
                            error = Math.abs(analytic[i] - numeric) /
                                Math.max(1, Math.abs(analytic[i]), Math.abs(numeric));

                        network.setWeights(weights);
                        assert(
                            error < 1e-4,
                            `${name} (${hiddenType}), weight ${i + 1}: ` +
                                `analytic ${analytic[i]}, numeric ${numeric}`
                        );
                    });
                });
            }
        });

        it('should leave plain numbers alone', function() {
            assert.equal(proc.reportSum('1', 2), 3);
            assert.equal(proc.reportMonadic('sqrt', 16), 4);
            assert.equal(proc.reportVariadicSum(new List([1, 2, 3])), 6);
            assert.equal(proc.reportMin(2, 5), 2);
            assert.equal(typeof proc.reportPower(2, 3), 'number');
        });

        it('should drop the graph in piecewise constant blocks', function() {
            const value = NNAutograd.mul(leaf(1.4), 2);
            assert.equal(proc.reportRound(value), 3);
            assert.equal(proc.reportMonadic('floor', value), 2);
            assert.equal(proc.reportGreaterThan(value, 2), true);
            assert(!(proc.reportMonadic('ceiling', value) instanceof GradValue));
        });

        it('should add up the gradients of a batch', function() {
            const network = layered('batch', 2, 2, 'sigmoid'),
                rows = [[0, 0], [0, 1], [1, 0], [1, 1]],
                lossOf = row => proc.reportPower(
                    proc.reportDifference(network.forward(row)[0], 1),
                    2
                ),
                expected = network.weights().map(() => 0);

            rows.forEach(row => {
                network.resetGradients();
                NNAutograd.backward(lossOf(row));
                network.gradients().forEach((grad, i) => expected[i] += grad);
            });

            network.resetGradients();
            NNAutograd.backward(
                proc.reportVariadicSum(new List(rows.map(lossOf)))
            );
            network.gradients().forEach((grad, i) =>
                assertClose(grad, expected[i], 1e-12, `gradient ${i + 1}`)
            );
        });

        it('should handle long chains without overflowing the stack', function() {
            const edge = {weight: 2, grad: 0};
            let total = 0;
            for (let i = 0; i < 200000; i++) {
                total = proc.reportSum(total, NNAutograd.leaf(edge));
            }
            NNAutograd.backward(total);
            assert.equal(edge.grad, 200000);
        });

        it('should give zero gradients for an untracked root', function() {
            const network = layered('zero', 1, 1, 'sum');
            network.resetGradients();
            NNAutograd.backward(5);
            NNAutograd.backward('abc');
            assert(network.gradients().every(grad => grad === 0));
        });

        describe('GradValue awareness', function() {
            let value;
            beforeEach(() => value = NNAutograd.mul(leaf(0.5), 3));

            it('should have type number', function() {
                assert.equal(proc.reportTypeOf(value), 'number');
                assert(proc.assertType(value, 'number'));
                assert(proc.reportIsA(value, 'number'));
            });

            it('should compare by value', function() {
                const {snapEquals} = driver.globals();
                assert(snapEquals(value, 1.5));
                assert(snapEquals('1.5', value));
                assert(!snapEquals(value, 2));
                assert(proc.reportEquals(new List([value]), new List([1.5])));
                assert(!isNaN(value));
            });

            it('should show the number in watchers and list cells', function() {
                const {CellMorph} = driver.globals(),
                    cell = new CellMorph(value);
                assert.equal(cell.contentsMorph.text, '1.5');
                assert.equal(cell.contents, value);
            });

            it('should show the number in speech bubbles', function() {
                const {SpriteBubbleMorph} = driver.globals(),
                    bubble = new SpriteBubbleMorph(value, ide().stage);
                assert.equal(bubble.contentsMorph.text, '1.5');
            });

            it('should show the number in result bubbles', function() {
                const {SpeechBubbleMorph} = driver.globals(),
                    block = ide().palette.contents.children
                        .find(child => child.showBubble);

                block.showBubble(value);
                const bubble = driver.world().children
                    .find(child => child instanceof SpeechBubbleMorph);
                assert.equal(bubble.contents.text, '1.5');
                bubble.destroy();
            });

            it('should show the number in table views', function() {
                const {TableCellMorph} = driver.globals();
                assert.equal(
                    TableCellMorph.prototype.dataRepresentation(value),
                    '1.5'
                );
            });

            it('should save variables as numbers', function() {
                const {VariableFrame} = driver.globals(),
                    frame = new VariableFrame(),
                    serializer = ide().serializer;

                frame.addVar('single', value);
                frame.addVar('many', new List([value, new List([value])]));
                const xml = frame.toXML(serializer);
                serializer.flush();
                assert(xml.includes('<variable name="single"><l>1.5</l></variable>'), xml);
                assert(!xml.includes('ref'), xml);
                assert.equal(xml.match(/1\.5/g).length, 3, xml);
            });

            it('should export as CSV and JSON', function() {
                const data = new List([value, 2]);
                assert(data.canBeCSV() && data.canBeJSON());
                assert.equal(data.asCSV(), '1.5,2');
                assert.equal(data.asJSON(), '[1.5,2]');
            });

            it('should send as a number in messages', function() {
                const message = ide().sockets.serializeMessage({
                    type: 'message',
                    content: {single: value, many: new List([value, 2])}
                });
                assert.equal(JSON.parse(message).content.single, 1.5);
                assert(JSON.parse(message).content.many.includes('1.5,2'));
            });

            it('should keep tracking through "change var by"', function() {
                const {VariableFrame} = driver.globals(),
                    frame = new VariableFrame(),
                    edge = {weight: 0.5, grad: 0};

                frame.addVar('loss', 0);
                frame.changeVar('loss', NNAutograd.mul(NNAutograd.leaf(edge), 3));
                frame.changeVar('loss', 1);
                frame.changeVar('loss', NNAutograd.mul(NNAutograd.leaf(edge), 2));
                const loss = frame.getVar('loss');
                assert(loss instanceof GradValue);
                assert.equal(+loss, 3.5);
                NNAutograd.backward(loss);
                assert.equal(edge.grad, 5);

                frame.addVar('plain', 1);
                frame.changeVar('plain', '2');
                assert.equal(frame.getVar('plain'), 3);
            });
        });
    });

    describe('model', function() {
        it('should reject self-loops, duplicates and cycles', function() {
            const network = new NeuralNetwork('rules'),
                a = network.addNode('sum'),
                b = network.addNode('sum'),
                c = network.addNode('sum'),
                rejects = (from, to) => {
                    try {
                        network.addEdge(from.id, to.id);
                    } catch (err) {
                        return err.message;
                    }
                    return null;
                };

            network.addEdge(a.id, b.id);
            network.addEdge(b.id, c.id);
            assert(rejects(a, a).includes('itself'));
            assert(rejects(a, b).includes('already connected'));
            assert(rejects(c, a).includes('loop'));
            assert(rejects(b, a).includes('loop'));
            assert.equal(network.edges.size, 2);
        });

        it('should only connect outputs to inputs', function() {
            const network = new NeuralNetwork('ports'),
                input = network.addNode('input'),
                other = network.addNode('input'),
                output = network.addNode('output'),
                fails = (from, to) => {
                    try {
                        network.addEdge(from.id, to.id);
                    } catch (err) {
                        return true;
                    }
                    return false;
                };

            assert(fails(output, input));
            assert(fails(input, other));
            assert(!fails(input, output));
        });

        it('should give new edges a random weight in [-1, 1]', function() {
            const network = layered('random', 3, 4, 'sum');
            assert(network.weights().every(weight => weight >= -1 && weight <= 1));
            assert(new Set(network.weights()).size > 1);
        });

        it('should keep the weight order when edges come and go', function() {
            const network = new NeuralNetwork('order'),
                input = network.addNode('input'),
                sums = [1, 2, 3].map(() => network.addNode('sum'));

            const edges = sums.map((sum, i) =>
                network.addEdge(input.id, sum.id, i + 1)
            );
            assert.equal(network.weights().join(), '1,2,3');
            network.removeEdge(edges[1].id);
            network.addEdge(sums[0].id, sums[1].id, 4);
            assert.equal(network.weights().join(), '1,3,4');
            assert.equal(network.edgePosition(edges[2].id), 2);
        });

        it('should remove the edges of a removed node', function() {
            const network = layered('remove', 2, 2, 'sum'),
                hidden = Array.from(network.nodes.values())
                    .find(node => node.type === 'sum'),
                removed = network.removeNode(hidden.id);

            assert.equal(removed.edges.length, 3);
            assert.equal(network.edges.size, 3);
            assert(Array.from(network.edges.values())
                .every(edge => edge.from !== hidden.id && edge.to !== hidden.id));
        });

        it('should number inputs and outputs', function() {
            const network = new NeuralNetwork('index'),
                inputs = [1, 2, 3].map(() => network.addNode('input'));

            assert.equal(inputs.map(node => node.index).join(), '1,2,3');
            network.setNodeIndex(inputs[2].id, 1);
            assert.equal(inputs.map(node => node.index).join(), '2,3,1');
            network.removeNode(inputs[0].id);
            assert.equal(network.inputNodes().map(node => node.id).join(),
                [inputs[2].id, inputs[1].id].join());
            assert.equal(network.inputNodes().map(node => node.index).join(), '1,2');
        });

        it('should evaluate nodes in topological order', function() {
            const network = new NeuralNetwork('topo'),
                output = network.addNode('output'),
                late = network.addNode('sum'),
                early = network.addNode('sum'),
                input = network.addNode('input');

            network.addEdge(late.id, output.id, 1);
            network.addEdge(early.id, late.id, 2);
            network.addEdge(input.id, early.id, 3);
            const order = network.topologicalOrder().map(node => node.id);
            assert.equal(order.join(), [input, early, late, output]
                .map(node => node.id).join());
            assert.equal(+network.forward([1])[0], 6);
        });

        it('should compute the built-in nodes', function() {
            const network = new NeuralNetwork('builtin'),
                input = network.addNode('input'),
                one = network.addNode('input'),  // for the bias
                nodes = ['sum', 'relu', 'sigmoid'].map(type => network.addNode(type));

            nodes.forEach(node => {
                const output = network.addNode('output');
                network.addEdge(input.id, node.id, 2);
                network.addEdge(one.id, node.id, -5);
                network.addEdge(node.id, output.id, 1);
            });
            network.addNode('output');  // no inputs

            let values = network.forward([1, 1]).map(value => +value);
            assert.equal(values[0], -3);
            assert.equal(values[1], 0);
            assertClose(values[2], 1 / (1 + Math.exp(3)), 1e-12);
            assert.equal(values[3], 0);

            values = network.forward(['4', 1]).map(value => +value);
            assert.equal(values[0], 3);
            assert.equal(values[1], 3);
        });

        it('should feed one network into another', function() {
            const first = new NeuralNetwork('first'),
                second = new NeuralNetwork('second'),
                connect = network => network.addEdge(
                    network.addNode('input').id,
                    network.addNode('output').id,
                    3
                );

            connect(first);
            connect(second);
            const [out] = second.forward(first.forward([2]));
            first.resetGradients();
            second.resetGradients();
            NNAutograd.backward(out);
            assert.equal(+out, 18);
            assert.equal(first.gradients()[0], 6);
            assert.equal(second.gradients()[0], 6);
        });
    });

    describe('several nodes at once', function() {
        // two inputs, three hidden nodes and an output, standing in columns
        function columns() {
            const network = new NeuralNetwork('Net'),
                at = (type, x, y) => network.addNode(type, {x, y}).id;

            return {
                network,
                inputs: [at('input', 0, 0), at('input', 12, 150)],
                hidden: [at('sum', 200, 300), at('relu', 210, 0), at('sum', 190, 150)],
                outputs: [at('output', 400, 100)]
            };
        }

        it('should find the layers of nodes by their columns', function() {
            const {network, inputs, hidden, outputs} = columns(),
                layers = network.layersOf(
                    [].concat(outputs, hidden, inputs),
                    50
                );

            assert.equal(layers.length, 3);
            // left to right, each from top to bottom
            assert.equal(
                layers.map(layer => layer.map(node => node.id).join()).join(' | '),
                [
                    inputs.join(),
                    [hidden[1], hidden[2], hidden[0]].join(),
                    outputs.join()
                ].join(' | ')
            );
        });

        it('should connect each layer to the next one densely', function() {
            const {network, inputs, hidden, outputs} = columns(),
                all = [].concat(inputs, hidden, outputs);

            assert.equal(network.connectDensely(all, 50).length, 2 * 3 + 3 * 1);
            hidden.forEach(to => {
                inputs.forEach(from => assert(network.edgeBetween(from, to)));
                assert(network.edgeBetween(to, outputs[0]));
            });
            // not from the inputs straight to the output
            assert(!network.edgeBetween(inputs[0], outputs[0]));
            // nothing left to do
            assert.equal(network.connectDensely(all, 50).length, 0);
            assert.equal(network.edges.size, 9);
        });

        it('should only add the missing connections', function() {
            const {network, inputs, hidden} = columns();

            network.addEdge(inputs[0], hidden[0], 0.25);
            const edges = network.connectDensely(inputs.concat(hidden), 50);
            assert.equal(edges.length, 5);
            assert.equal(network.edgeBetween(inputs[0], hidden[0]).weight, 0.25);
        });

        it('should not connect the nodes of a single column', function() {
            const {network, inputs, hidden} = columns();

            assert.equal(network.connectDensely(hidden, 50).length, 0);
            assert.equal(network.connectDensely(inputs, 50).length, 0);
            assert.equal(network.edges.size, 0);
        });

        it('should skip connections which are not possible', function() {
            const network = new NeuralNetwork('Net'),
                output = network.addNode('output', {x: 0, y: 0}),
                sum = network.addNode('sum', {x: 0, y: 150}),
                input = network.addNode('input', {x: 200, y: 0}),
                relu = network.addNode('relu', {x: 200, y: 150});

            // left column -> right column: only sum -> relu can be made
            const edges = network.connectDensely(
                [output.id, sum.id, input.id, relu.id],
                50
            );
            assert.equal(edges.length, 1);
            assert.equal(edges[0].from, sum.id);
            assert.equal(edges[0].to, relu.id);
        });

        it('should disconnect nodes from each other', function() {
            const {network, inputs, hidden, outputs} = columns(),
                all = [].concat(inputs, hidden, outputs);

            network.connectDensely(all, 50);
            // two nodes: the edge between them
            let removed = network.disconnect([inputs[0], hidden[0]]);
            assert.equal(removed.length, 1);
            assert(!network.edgeBetween(inputs[0], hidden[0]));
            assert.equal(network.edges.size, 8);
            // nothing between the two inputs
            assert.equal(network.disconnect(inputs).length, 0);
            // several nodes: every edge among them, but no other
            removed = network.disconnect(inputs.concat(hidden));
            assert.equal(removed.length, 5);
            assert.equal(network.edges.size, 3);
            hidden.forEach(id => assert(network.edgeBetween(id, outputs[0])));
        });

        it('should disconnect a single node from everything', function() {
            const {network, inputs, hidden, outputs} = columns();

            network.connectDensely([].concat(inputs, hidden, outputs), 50);
            assert.equal(network.disconnect([hidden[0]]).length, 3);
            assert.equal(network.edges.size, 6);
            assert.equal(network.nodes.size, 6);
        });

        it('should find the layers the data flows through', function() {
            const network = new NeuralNetwork('Net'),
                add = type => network.addNode(type).id,
                [in1, in2] = [add('input'), add('input')],
                [a, b, c] = [add('sum'), add('relu'), add('sum')],
                [out1, out2] = [add('output'), add('output')],
                loose = add('sigmoid');

            // in1 -> a -> b -> out1, in2 -> b, a -> out2 (a short cut),
            // c feeds b but gets nothing itself
            [[in1, a], [a, b], [b, out1], [in2, b], [a, out2], [c, b]]
                .forEach(([from, to]) => network.addEdge(from, to));

            const ids = layer => layer.map(node => node.id).sort().join();
            const layers = network.layers();
            assert.equal(layers.length, 4);
            assert.equal(ids(layers[0]), [in1, in2].join());
            // not among the inputs, though nothing leads to them
            assert.equal(ids(layers[1]), [a, c, loose].sort().join());
            assert.equal(ids(layers[2]), String(b));
            // the outputs together, however short the way to them
            assert.equal(ids(layers[3]), [out1, out2].join());
        });

        it('should arrange the nodes in columns', function() {
            const {network, inputs, hidden, outputs} = columns();

            network.connectDensely([].concat(inputs, hidden, outputs), 50);
            network.setNodeIndex(inputs[1], 1);  // swap the inputs
            network.arrange({size: 100, columnGap: 150, rowGap: 30, left: 40, top: 60});

            const at = id => {
                const {x, y} = network.nodes.get(id).position;
                return x + ',' + y;
            };
            // three hidden nodes are the tallest column, the others are
            // centered on it; inputs by their index
            assert.equal(at(inputs[1]), '40,125');
            assert.equal(at(inputs[0]), '40,255');
            // the hidden nodes keep their order from top to bottom
            assert.equal(at(hidden[1]), '290,60');
            assert.equal(at(hidden[2]), '290,190');
            assert.equal(at(hidden[0]), '290,320');
            assert.equal(at(outputs[0]), '540,190');
        });

        it('should place nodes near those they get their inputs from', function() {
            const network = new NeuralNetwork('Net'),
                top = network.addNode('input'),
                bottom = network.addNode('input'),
                // made (and standing) the other way around
                forBottom = network.addNode('sum', {x: 300, y: 0}),
                forTop = network.addNode('sum', {x: 300, y: 200});

            network.addEdge(top.id, forTop.id);
            network.addEdge(bottom.id, forBottom.id);
            network.arrange();
            assert(forTop.position.y < forBottom.position.y);
            assert.equal(forTop.position.y, top.position.y);
            assert.equal(forBottom.position.y, bottom.position.y);
        });

        it('should duplicate nodes with the connections among them', function() {
            const {network, inputs, hidden, outputs} = columns();

            network.connectDensely([].concat(inputs, hidden, outputs), 50);
            const copies = network.duplicateNodes(
                    hidden.concat(outputs),
                    {x: 0, y: 500}
                ),
                ids = copies.map(node => node.id);

            assert.equal(copies.length, 4);
            assert.equal(network.nodes.size, 10);
            assert.equal(
                copies.map(node => node.type).join(),
                'sum,relu,sum,output'
            );
            assert.equal(copies[0].position.x, 200);
            assert.equal(copies[0].position.y, 800);
            assert.equal(copies[3].index, 2);  // the second output

            // the three edges among the copied nodes, with their weights,
            // but not those to the nodes which were not copied
            assert.equal(network.edges.size, 9 + 3);
            hidden.forEach((id, i) => {
                const original = network.edgeBetween(id, outputs[0]),
                    copy = network.edgeBetween(ids[i], ids[3]);
                assert.equal(copy.weight, original.weight);
                assert(!network.edgeBetween(inputs[0], ids[i]));
            });
        });
    });

    describe('stacks', function() {
        // four inputs in a column, a sum and an output
        function column() {
            const network = new NeuralNetwork('Net'),
                inputs = [0, 1, 2, 3].map(i =>
                    network.addNode('input', {x: 0, y: 120 * i}).id),
                sum = network.addNode('sum', {x: 250, y: 0}).id,
                output = network.addNode('output', {x: 500, y: 0}).id;

            inputs.forEach(id => network.addEdge(id, sum));
            network.addEdge(sum, output);
            return {network, inputs, sum, output};
        }
        const at = (network, id) => {
            const {x, y} = network.nodes.get(id).position;
            return x + ',' + y;
        };

        it('should stack nodes where the highest one is, each a little lower', function() {
            const {network, inputs} = column(),
                {x, y} = NeuralNetwork.STACK_OFFSET,
                stack = network.stackNodes([inputs[2], inputs[0], inputs[3]]);

            assert(stack);
            assert.equal(at(network, inputs[0]), '0,0');
            assert.equal(at(network, inputs[2]), `${x},${y}`);
            assert.equal(at(network, inputs[3]), `${2 * x},${2 * y}`);
            assert.equal(at(network, inputs[1]), '0,120');  // not on it
            assert.equal(
                network.stackMembers(stack).map(node => node.id).join(),
                [inputs[0], inputs[2], inputs[3]].join()
            );
            // the ports of one node are never behind those of the next one
            assert(y >= 12);
        });

        it('should take a whole stack when given one of its nodes', function() {
            const {network, inputs, sum} = column();

            network.stackNodes(inputs.slice(0, 2));
            assert.equal(network.withStacks([inputs[1]]).sort().join(),
                inputs.slice(0, 2).sort().join());
            // stacking a node of a stack with others: one bigger stack
            const stack = network.stackNodes([inputs[0], inputs[2], sum]);
            assert.equal(network.stackMembers(stack).length, 4);
            assert.equal(network.nodes.get(inputs[1]).stack, stack);
        });

        it('should not make a stack of one, or keep one', function() {
            const {network, inputs} = column();

            assert.equal(network.stackNodes([inputs[0]]), null);
            assert.equal(network.nodes.get(inputs[0]).stack, null);
            network.stackNodes(inputs.slice(0, 2));
            network.removeNode(inputs[1]);
            assert.equal(network.nodes.get(inputs[0]).stack, null);
        });

        it('should unstack into a column', function() {
            const {network, inputs} = column(),
                stack = network.stackNodes(inputs);

            inputs.forEach(id => {  // dragged, as a whole
                const {x, y} = network.nodes.get(id).position;
                network.moveNode(id, {x: x + 40, y: y + 30});
            });
            const freed = network.unstackNodes([inputs[2]], 120);
            assert.equal(freed.length, 4);
            assert(inputs.every(id => network.nodes.get(id).stack === null));
            assert.equal(network.stackMembers(stack).length, 0);
            assert.equal(at(network, inputs[0]), '40,30');
            assert.equal(at(network, inputs[3]), '40,390');  // 30 + 3 x 120
        });

        it('should keep stacks together when cleaning up', function() {
            const {network, inputs, sum, output} = column(),
                {y} = NeuralNetwork.STACK_OFFSET;

            network.stackNodes(inputs.slice(1));  // three of the four inputs
            network.arrange({size: 100, rowGap: 30, columnGap: 150, left: 40, top: 60});

            const ys = inputs.map(id => network.nodes.get(id).position.y),
                xs = inputs.map(id => network.nodes.get(id).position.x);
            assert.equal(new Set(xs).size, 1);  // one column
            // a node, then the stack: its nodes the offset apart
            assert.equal(ys[2] - ys[1], y);
            assert.equal(ys[3] - ys[2], y);
            assert(ys[1] >= ys[0] + 100 + 30);
            // the other columns centered on the inputs
            const middle = (ys[0] + ys[3] + 100) / 2;
            assertClose(network.nodes.get(sum).position.y + 50, middle, 1);
            assertClose(network.nodes.get(output).position.y + 50, middle, 1);
        });

        it('should copy a stack as a stack of its own', function() {
            const {network, inputs} = column(),
                stack = network.stackNodes(inputs.slice(0, 3)),
                copies = network.duplicateNodes(inputs.slice(0, 3), {x: 0, y: 500});

            const copied = copies[0].stack;
            assert(copied !== null && copied !== stack);
            assert(copies.every(node => node.stack === copied));
            assert.equal(network.stackMembers(stack).length, 3);
        });

        it('should be saved and loaded', async function() {
            const {network, inputs} = column(),
                stack = network.stackNodes(inputs.slice(0, 3));

            useNetwork(network);
            await SnapActions.openProject(ide().serializer.serialize(ide().stage));
            const loaded = workspace().getNetwork('Net');
            assert(loaded !== network);
            assert.equal(loaded.stackMembers(stack).length, 3);
            assert.equal(loaded.nodes.get(inputs[3]).stack, null);
            // new ids do not clash with the stack's
            assert(loaded.addNode('sum').id !== stack);
        });
    });

    describe('setting', function() {
        let MorphicPreferences, saved;
        const tabs = () => ide().spriteBar.tabBar.children
            .map(tab => tab.labelString);
        // the items of the settings menu as it is shown on a plain click
        // (a shift-click shows those for developers as well, in red)
        const settingsItems = () => {
            driver.world().currentKey = null;
            return ide().settingsMenu().items.map(item => ({
                label: [].concat(item[0])
                    .map(part => String(part.text || part)).join(' '),
                isForDevelopers: !!item[3]
            }));
        };

        before(() => {
            MorphicPreferences = driver.globals().MorphicPreferences;
            saved = ide().getSetting('nntab');
        });

        after(() => {  // as it was: the tab on for the other tests
            if (saved) {
                ide().saveSetting('nntab', saved);
            } else {
                ide().removeSetting('nntab');
            }
            if (!MorphicPreferences.showNNTab) {
                MorphicPreferences.showNNTab = true;
                ide().refreshIDE();
            }
        });

        it('should be off unless turned on', function() {
            ide().removeSetting('nntab');
            ide().applySavedSettings();
            assert.equal(MorphicPreferences.showNNTab, false);
            ide().saveSetting('nntab', true);
            ide().applySavedSettings();
            assert.equal(MorphicPreferences.showNNTab, true);
        });

        it('should be in the settings menu for everyone', function() {
            const item = settingsItems()
                .find(each => each.label.includes('Neural Network tab'));
            assert(item, settingsItems().map(each => each.label).join(' | '));
            assert(!item.isForDevelopers);
        });

        it('should hide and show the tab and its blocks, and keep the choice', function() {
            const categories = () => ide().categories.children
                .map(button => button.labelString);

            ide().spriteBar.tabBar.tabTo('nn');
            ide().toggleNNTab();  // off
            assert.equal(MorphicPreferences.showNNTab, false);
            assert(!ide().getSetting('nntab'));
            assert(!tabs().includes('Neural Network'), tabs().join());
            assert(!categories().includes('Neural Net'), categories().join());
            assert.notEqual(ide().currentTab, 'nn');

            ide().toggleNNTab();  // on
            assert.equal(MorphicPreferences.showNNTab, true);
            assert(ide().getSetting('nntab'));
            assert(tabs().includes('Neural Network'), tabs().join());
            assert(categories().includes('Neural Net'), categories().join());
        });
    });

    describe('blocks', function() {
        it('should only be found when the Neural Network tab is enabled', function() {
            const {MorphicPreferences} = driver.globals(),
                sprite = ide().currentSprite,
                shown = MorphicPreferences.showNNTab,
                find = () => sprite.blocksMatching('gradients')
                    .map(block => block.selector);

            try {
                MorphicPreferences.showNNTab = true;
                assert(find().includes('reportNNGradients'));
                MorphicPreferences.showNNTab = false;
                assert(!find().includes('reportNNGradients'));
            } finally {
                MorphicPreferences.showNNTab = shown;
            }
        });

        it('should report a list of outputs', async function() {
            const network = useNetwork(new NeuralNetwork('Net')),
                input = network.addNode('input');

            network.addEdge(input.id, network.addNode('output').id, 2);
            network.addEdge(input.id, network.addNode('output').id, 3);
            const result = await run(report(forward('Net', 4)));
            assert(result instanceof List);
            assert.equal(result.length(), 2);
            assert(result.at(1) instanceof GradValue);
            assert.equal(+result.at(1), 8);
            assert.equal(+result.at(2), 12);
        });

        it('should read, set and randomize weights', async function() {
            const network = useNetwork(layered('Net', 2, 2, 'sum'));

            await run(`<script><block s="doSetNNWeights"><l>Net</l>${
                list(1, 2, 3, 4, 5, 6)
            }</block></script>`);
            assert.equal(network.weights().join(), '1,2,3,4,5,6');

            const weights = await run(
                report('<block s="reportNNWeights"><l>Net</l></block>')
            );
            assert.equal(weights.asArray().join(), '1,2,3,4,5,6');
            assert(weights.asArray().every(weight => typeof weight === 'number'));

            await run('<script><block s="doRandomizeNNWeights"><l>Net</l></block></script>');
            assert(network.weights().every(weight => weight >= -1 && weight <= 1));

            const error = await errorOf(`<script><block s="doSetNNWeights"><l>Net</l>${
                list(1, 2)
            }</block></script>`);
            assert(error.includes('has 6 weights but got 2'), error);
        });

        it('should compute gradients through ordinary blocks', async function() {
            const network = useNetwork(new NeuralNetwork('Net'));

            network.addEdge(
                network.addNode('input').id,
                network.addNode('output').id,
                0.5
            );
            // loss = (out - 3)^2 via subtract and power blocks
            const gradients = await run(`<script>
                <block s="doNNBackward"><block s="reportPower">
                    <block s="reportDifference">${item(1, forward('Net', 2))}<l>3</l></block>
                    <l>2</l>
                </block></block>
                <block s="doReport"><block s="reportNNGradients"><l>Net</l></block></block>
            </script>`);
            assert.equal(gradients.at(1), -8);
            assert.equal(typeof gradients.at(1), 'number');
        });

        it('should reset the gradients of every network', async function() {
            const first = useNetwork(new NeuralNetwork('First')),
                second = workspace().addNetwork('Second');

            [first, second].forEach(network => network.addEdge(
                network.addNode('input').id,
                network.addNode('output').id,
                2
            ));
            const backward = name => `<script><block s="doNNBackward">${
                item(1, forward(name, 5))
            }</block></script>`;

            await run(backward('First'));
            assert.equal(first.gradients()[0], 5);
            await run(backward('Second'));
            assert.equal(first.gradients()[0], 0);
            assert.equal(second.gradients()[0], 5);
        });

        it('should report the untracked number', async function() {
            const network = useNetwork(new NeuralNetwork('Net'));
            network.addEdge(
                network.addNode('input').id,
                network.addNode('output').id,
                2
            );
            const value = await run(report(
                `<block s="reportNNUntracked">${item(1, forward('Net', 5))}</block>`
            ));
            assert.equal(value, 10);
            assert.equal(typeof value, 'number');
        });

        it('should show each error on the calling block', async function() {
            const network = useNetwork(layered('Net', 3, 1, 'sum')),
                bad = newDefinition(
                    'ReLU',
                    '<script><block s="doReport"><l>hello</l></block></script>'
                );

            assert.equal(
                await errorOf(report(forward('Nope', 1))),
                'Error\nNo neural network named "Nope"'
            );
            assert.equal(
                await errorOf(report(forward('Net', 1, 2))),
                'Error\nNetwork "Net" has 3 input nodes but got 2 inputs'
            );
            assert.equal(
                await errorOf(report(forward('Net', 1, 'abc', 3))),
                'Error\nInput 2 is not a number or a list of numbers'
            );
            assert.equal(
                await errorOf(`<script><block s="doNNBackward">${list(1, 2)}</block></script>`),
                'Error\nExpected one number. Use sum to combine a list first.'
            );

            const noOutput = workspace().addNetwork('Empty');
            noOutput.addNode('input');
            assert.equal(
                await errorOf(report(forward('Empty', 1))),
                'Error\nNetwork "Empty" has no output node'
            );

            const custom = workspace().addNetwork('Custom'),
                node = custom.addNode('custom', null, bad);
            custom.addEdge(custom.addNode('input').id, node.id);
            custom.addEdge(node.id, custom.addNode('output').id);
            assert.equal(
                await errorOf(report(forward('Custom', 1))),
                `Error\nNode "${bad.name} ${node.id}" reported text, ` +
                    'expected a number or a list of numbers'
            );
            assert(network);
        });

        it('should train XOR with the reference script', async function() {
            let solved = 0;
            for (let attempt = 0; attempt < 5; attempt++) {
                useNetwork(layered('XOR', 2, 2, 'sigmoid', null, true));
                const loss = await run(trainingScript('XOR', 5000), 110000);
                assert(loss instanceof GradValue);
                if (+loss < 0.05) {
                    solved += 1;
                }
            }
            assert(solved >= 4, `only ${solved} of 5 random starts reached loss < 0.05`);
        });
    });

    describe('custom nodes', function() {
        it('should behave like a plain neuron by default', async function() {
            const definition = newDefinition('Neuron'),
                network = useNetwork(layered('Net', 2, 2, 'custom', definition)),
                twin = layered('Twin', 2, 2, 'sum');

            workspace().definitions.push(definition);
            twin.setWeights(network.weights());
            const result = await run(report(forward('Net', 0.3, -0.8)));
            assertClose(+result.at(1), +twin.forward([0.3, -0.8])[0], 1e-12);
        });

        it('should have exactly one list input', function() {
            const definition = newDefinition('Neuron');
            assert.equal(definition.inputNames().join(), 'inputs');
            assert.equal(definition.body.inputs.join(), 'inputs');
            assert.equal(definition.definition.declarations.get('inputs')[0], '%l');
            assert.equal(definition.definition.category, 'nn');
            assert(!ide().stage.globalBlocks.includes(definition.definition));
        });

        it('should differentiate a ReLU written with "if"', async function() {
            // if sum(inputs) > 0 then sum(inputs) else 0
            const definition = newDefinition('My ReLU', NNNodeDefinition.SCRIPTS.relu),
                network = useNetwork(new NeuralNetwork('Net')),
                node = network.addNode('custom', null, definition);

            workspace().definitions.push(definition);
            network.addEdge(network.addNode('input').id, node.id, 2);
            network.addEdge(node.id, network.addNode('output').id, 3);
            const gradientsFor = input => run(`<script>
                <block s="doNNBackward">${item(1, forward('Net', input))}</block>
                <block s="doReport"><block s="reportNNGradients"><l>Net</l></block></block>
            </script>`);

            assert.equal((await gradientsFor(-1)).asArray().join(), '0,0');
            // out = 3 * (2 * 5): d/dw1 = 3 * 5, d/dw2 = 2 * 5
            assert.equal((await gradientsFor(5)).asArray().join(), '15,10');
        });

        it('should match the built-in nodes when editing a copy', async function() {
            for (const type of ['sum', 'relu', 'sigmoid']) {
                const definition = newDefinition(type + ' copy', NNNodeDefinition.SCRIPTS[type]),
                    network = useNetwork(layered('Net', 2, 3, 'custom', definition)),
                    twin = layered('Twin', 2, 3, type);

                workspace().definitions.push(definition);
                twin.setWeights(network.weights());
                const [expected] = twin.forward([0.7, -0.2]);
                twin.resetGradients();
                NNAutograd.backward(expected);

                const gradients = await run(`<script>
                    <block s="doNNBackward">${item(1, forward('Net', 0.7, -0.2))}</block>
                    <block s="doReport"><block s="reportNNGradients"><l>Net</l></block></block>
                </script>`);
                gradients.asArray().forEach((grad, i) =>
                    assertClose(grad, twin.gradients()[i], 1e-12, `${type} gradient ${i + 1}`)
                );
            }
        });

        it('should stop a forward pass inside a custom node', async function() {
            const definition = newDefinition(
                    'Forever',
                    '<script><block s="doForever"><script>' +
                        '<block s="doSetVar"><l>inputs</l><l>1</l></block>' +
                    '</script></block></script>'
                ),
                network = useNetwork(new NeuralNetwork('Net')),
                node = network.addNode('custom', null, definition),
                threads = ide().stage.threads;

            network.addEdge(network.addNode('input').id, node.id);
            network.addEdge(node.id, network.addNode('output').id);
            const sprite = ide().currentSprite,
                block = SnapActions.deserializeBlock(report(forward('Net', 1)), sprite);

            sprite.scripts.add(block);
            const proc = threads.startProcess(block, sprite);
            await driver.sleep(300);
            assert(threads.processes.includes(proc), 'not running');
            threads.stopAll();  // the stop sign
            await driver.expect(
                () => !threads.processes.includes(proc),
                'forward pass did not stop'
            );
            block.destroy();
        });

        it('should refuse to delete a node type which is in use', function() {
            const definition = newDefinition('Used'),
                network = useNetwork(new NeuralNetwork('Net'));

            workspace().definitions.push(definition);
            const node = network.addNode('custom', null, definition);
            try {
                workspace().removeDefinition(definition);
                assert(false, 'deleted a node type which is in use');
            } catch (err) {
                assert(err.message.includes('while a node is using it'), err.message);
            }
            network.removeNode(node.id);
            workspace().removeDefinition(definition);
            assert.equal(workspace().definitions.length, 0);
        });
    });

    describe('lists on connections', function() {
        let List;
        before(() => {
            List = driver.globals().List;
        });
        const flat = value => value instanceof List ?
            '[' + value.asArray().map(flat).join(' ') + ']' : String(+value);

        // a list and a number -> node -> output; edge weights 2, 1 and 1
        function mixed(type, definition) {
            const network = useNetwork(new NeuralNetwork('Net')),
                node = network.addNode(type, null, definition);

            if (definition && !workspace().definitions.includes(definition)) {
                workspace().definitions.push(definition);
            }
            network.addEdge(network.addNode('input').id, node.id, 2);
            network.addEdge(network.addNode('input').id, node.id, 1);
            network.addEdge(node.id, network.addNode('output').id, 1);
            return network;
        }

        it('should scale and add lists item by item', function() {
            const network = mixed('sum'),
                [out] = network.forward([new List([1, 2, 3]), 10]);

            assert.equal(flat(out), '[12 14 16]');
        });

        it('should apply the built-in nodes to every item', function() {
            let [out] = mixed('relu').forward([new List([1, -2, -9]), 5]);
            assert.equal(flat(out), '[7 1 0]');

            [out] = mixed('sigmoid').forward([new List([0, 50, -50]), 0]);
            assert.equal(+out.at(1), 0.5);
            assertClose(+out.at(2), 1, 1e-9);
            assertClose(+out.at(3), 0, 1e-9);
        });

        it('should work with lists of lists', function() {
            const table = new List([new List([1, 2]), new List([3, 4])]),
                [out] = mixed('sum').forward([table, 1]);

            assert.equal(flat(out), '[[3 5] [7 9]]');
        });

        it('should compute gradients through lists', function() {
            const network = mixed('sum'),
                [out] = network.forward([new List([1, 2, 3]), 10]);

            workspace().resetGradients();
            NNAutograd.backward(NNAutograd.sum(out.asArray()));
            // out = w3 * (w1 * [1 2 3] + w2 * 10), summed
            assert.equal(network.gradients().join(), '6,30,42');
        });

        it('should pass lists through the blocks and custom nodes', async function() {
            // the default node script: sum of the inputs
            mixed('custom', newDefinition('Plain'));
            let out = await run(report(forward('Net', list(1, 2, 3), 10)));
            assert.equal(flat(out.at(1)), '[12 14 16]');

            // a node which turns its list into one number
            mixed('custom', newDefinition('Total', `<script><block s="doReport">
                <block s="reportVariadicSum">${item(1, getVar('inputs'))}</block>
            </block></script>`));
            out = await run(report(forward('Net', list(1, 2, 3), 10)));
            assert.equal(flat(out.at(1)), '12');

            const gradients = await run(`<script>
                <block s="doNNBackward">${item(1, forward('Net', list(1, 2, 3), 10))}</block>
                <block s="doReport"><block s="reportNNGradients"><l>Net</l></block></block>
            </script>`);
            assert.equal(gradients.asArray().join(), '6,0,12');
        });

        it('should have a ReLU script which works for lists', async function() {
            mixed('custom', newDefinition('My ReLU', NNNodeDefinition.SCRIPTS.relu));
            const out = await run(report(forward('Net', list(1, -2, -9), 5)));
            assert.equal(flat(out.at(1)), '[7 1 0]');
        });

        it('should reject lists with other things in them', async function() {
            mixed('sum');
            assert.equal(
                await errorOf(report(forward('Net', list(1, 'abc'), 2))),
                'Error\nInput 1 is not a number or a list of numbers'
            );
        });
    });

    describe('fixed connections', function() {
        // in1 -> sum (fixed at 1), in2 -> sum (0.5), sum -> out (2)
        function withFixed() {
            const network = useNetwork(new NeuralNetwork('Net')),
                node = network.addNode('sum'),
                fixed = network.addEdge(network.addNode('input').id, node.id, 1),
                trained = network.addEdge(network.addNode('input').id, node.id, 0.5),
                last = network.addEdge(node.id, network.addNode('output').id, 2);

            network.setEdgeFixed(fixed.id, true);
            return {network, fixed, trained, last};
        }

        it('should leave them out of the weights and gradients', function() {
            const {network, fixed, trained, last} = withFixed();

            assert.equal(network.weights().join(), '0.5,2');
            assert.equal(network.edgePosition(fixed.id), 0);
            assert.equal(network.edgePosition(trained.id), 1);
            assert.equal(network.edgePosition(last.id), 2);

            const [out] = network.forward([3, 4]);
            assert.equal(+out, 10);  // 2 * (3 * 1 + 4 * 0.5)
            workspace().resetGradients();
            NNAutograd.backward(out);
            assert.equal(network.gradients().join(), '8,5');
            assert.equal(fixed.grad, 0);
        });

        it('should not change when the weights are set', function() {
            const {network, fixed} = withFixed();

            network.setWeights([3, 4]);
            network.randomizeWeights();
            assert.equal(fixed.weight, 1);
            assert.equal(network.weights().length, 2);
            let error = null;
            try {
                network.setWeights([1, 2, 3]);
            } catch (e) {
                error = e.message;
            }
            assert(error.includes('has 2 weights but got 3'), error);
        });

        it('should be trained again when asked to', function() {
            const {network, fixed} = withFixed();

            network.setEdgeFixed(fixed.id, false);
            assert.equal(network.weights().join(), '1,0.5,2');
        });

        it('should be saved, loaded and duplicated', async function() {
            const {network, fixed} = withFixed();

            await SnapActions.openProject(ide().serializer.serialize(ide().stage));
            const loaded = workspace().getNetwork('Net');
            assert(loaded !== network);
            assert.equal(loaded.edges.get(fixed.id).fixed, true);
            assert.equal(loaded.weights().join(), '0.5,2');

            loaded.duplicateNodes(Array.from(loaded.nodes.keys()));
            assert.equal(
                Array.from(loaded.edges.values()).filter(edge => edge.fixed).length,
                2
            );
        });
    });

    describe('weights inside nodes', function() {
        const nodeWeights = (name, ...sizes) =>
            `<block s="doDeclareNNNodeWeights"><l>${name}</l><list>${
                sizes.map(size => typeof size === 'string' && size[0] === '<' ?
                    size : `<l>${size}</l>`).join('')
            }</list></block>`;
        const sumOf = expression =>
            `<block s="reportVariadicSum">${expression}</block>`;
        const times = (a, b) =>
            `<block s="reportVariadicProduct"><list>${a}${b}</list></block>`;
        const plus = (a, b) =>
            `<block s="reportVariadicSum"><list>${a}${b}</list></block>`;
        const script = (...blocks) => `<script>${blocks.join('')}</script>`;
        const reports = expression =>
            `<block s="doReport">${expression}</block>`;

        // inputs -> one custom node -> output, all edge weights 1
        function around(definition, inputCount) {
            const network = useNetwork(new NeuralNetwork('Net')),
                node = network.addNode('custom', null, definition);

            if (!workspace().definitions.includes(definition)) {
                workspace().definitions.push(definition);
            }
            for (let i = 0; i < inputCount; i++) {
                network.addEdge(network.addNode('input').id, node.id, 1);
            }
            network.addEdge(node.id, network.addNode('output').id, 1);
            return {network, node};
        }

        // sum (inputs x k), with two weights "k" of the node's own
        const kernel = () => newDefinition('Kernel', script(
            nodeWeights('k', 2),
            reports(sumOf(times(getVar('inputs'), getVar('k'))))
        ));

        it('should give a node weights of its own', async function() {
            const {network, node} = around(kernel(), 2);

            assert.equal(network.weights().length, 3);  // not yet asked for
            await run(report(forward('Net', 3, 4)));
            assert.equal(node.weights.get('k').shape.join(), '2');
            const weights = network.weights();
            assert.equal(weights.length, 3 + 2);  // after those of the edges
            weights.slice(3).forEach(weight =>
                assert(weight >= -1 && weight <= 1)
            );
            assert.equal(network.nodeWeightsPosition(node.id, 'k'), 4);

            // they keep their values from one run to the next
            await run(report(forward('Net', 3, 4)));
            assert.equal(network.weights().join(), weights.join());
        });

        it('should read, set and train them like the other weights', async function() {
            const {network} = around(kernel(), 2);

            await run(report(forward('Net', 3, 4)));
            const gradients = await run(`<script>
                <block s="doSetNNWeights"><l>Net</l>${list(1, 1, 1, 0.5, -2)}</block>
                <block s="doNNBackward">${item(1, forward('Net', 3, 4))}</block>
                <block s="doReport"><block s="reportNNGradients"><l>Net</l></block></block>
            </script>`);

            // out = w3 * (w1 * 3 * k1 + w2 * 4 * k2)
            assert.equal(network.weights().join(), '1,1,1,0.5,-2');
            assert.equal(+network.forward([3, 4], (node, inputs, weights) => {
                const k = weights('k', [2]);
                return NNAutograd.add(
                    NNAutograd.mul(inputs[0], k[0]),
                    NNAutograd.mul(inputs[1], k[1])
                );
            })[0], -6.5);
            assert.equal(gradients.asArray().join(), '1.5,-8,-6.5,3,4');
            assert.equal(network.gradients().join(), '1.5,-8,-6.5,3,4');

            await run(`<script>
                <block s="doRandomizeNNWeights"><l>Net</l></block>
            </script>`);
            assert.notEqual(network.weights().slice(3).join(), '0.5,-2');
        });

        it('should give each node its own', async function() {
            const definition = kernel(),
                network = useNetwork(layered('Net', 2, 3, 'custom', definition));

            await run(report(forward('Net', 1, 1)));
            const hidden = network.nodesOfType('custom');
            assert.equal(network.weights().length, 9 + 3 * 2);
            hidden.forEach((node, i) => assert.equal(
                network.nodeWeightsPosition(node.id, 'k'),
                10 + 2 * i
            ));
            const all = network.weights().slice(9);
            assert.equal(new Set(all).size, 6);
        });

        it('should be one number without a size', async function() {
            // sum (inputs) + b
            const {network} = around(newDefinition('Biased', script(
                nodeWeights('b'),
                reports(plus(sumOf(getVar('inputs')), getVar('b')))
            )), 1);

            await run(report(forward('Net', 5)));
            assert.equal(network.weights().length, 3);
            network.setWeights([1, 1, 0.25]);
            assert.equal(+(await run(report(forward('Net', 5)))).at(1), 5.25);
        });

        it('should be a table with two sizes', async function() {
            // reports 100 x rows + 10 x columns + (row 2, column 1)
            const length = of => `<block s="reportListAttribute">
                    <l><option>length</option></l>${of}</block>`,
                {network, node} = around(newDefinition('Table', script(
                    nodeWeights('m', 2, 3),
                    reports(plus(
                        times('<l>100</l>', length(getVar('m'))),
                        plus(
                            times('<l>10</l>', length(item(1, getVar('m')))),
                            item(1, item(2, getVar('m')))
                        )
                    ))
                )), 1);

            await run(report(forward('Net', 0)));
            assert.equal(node.weights.get('m').shape.join(), '2,3');
            assert.equal(network.weights().length, 2 + 6);
            // row by row
            network.setWeights([1, 1, 1, 2, 3, 4, 5, 6]);
            assert.equal(+(await run(report(forward('Net', 0)))).at(1), 234);
        });

        it('should start over when the size changes', async function() {
            const globals = ide().stage.globalVariables(),
                {network, node} = around(newDefinition('Sized', script(
                    nodeWeights('k', getVar('nn size')),
                    reports(sumOf(getVar('k')))
                )), 1);

            globals.addVar('nn size', 2);
            await run(report(forward('Net', 0)));
            network.setWeights([1, 1, 5, 5]);
            globals.setVar('nn size', 3);
            await run(report(forward('Net', 0)));
            assert.equal(node.weights.get('k').shape.join(), '3');
            assert.equal(network.weights().length, 2 + 3);
            network.weights().slice(2).forEach(weight => assert(weight <= 1));
            globals.deleteVar('nn size');
        });

        it('should forget those which the script no longer asks for', async function() {
            const globals = ide().stage.globalVariables(),
                {network, node} = around(newDefinition('Sometimes', script(
                    nodeWeights('a'),
                    `<block s="doIf">
                        <block s="reportEquals">${getVar('nn flag')}<l>1</l></block>
                        ${script(nodeWeights('b', 2))}
                    </block>`,
                    reports(getVar('a'))
                )), 1);

            globals.addVar('nn flag', 1);
            await run(report(forward('Net', 0)));
            assert.equal(Array.from(node.weights.keys()).join(), 'a,b');
            assert.equal(network.weights().length, 2 + 1 + 2);
            globals.setVar('nn flag', 0);
            await run(report(forward('Net', 0)));
            assert.equal(Array.from(node.weights.keys()).join(), 'a');
            assert.equal(network.weights().length, 2 + 1);
            globals.deleteVar('nn flag');
        });

        it('should only work in the script of a node', async function() {
            const error = await errorOf(script(nodeWeights('w', 2)));
            assert(error.includes('only be used in the script of a node'), error);
        });

        it('should check the sizes', async function() {
            for (const size of [0, 2.5, -1, 'abc']) {
                around(newDefinition('Bad ' + size, script(
                    nodeWeights('k', size),
                    reports('<l>1</l>')
                )), 1);
                const error = await errorOf(report(forward('Net', 0)));
                assert(error.includes('whole numbers above 0'), `${size}: ${error}`);
            }
        });

        it('should train a node with a bias of its own', async function() {
            // y = 2x + 3 with out = w2 * (w1 * x + b)
            const {network} = around(newDefinition('Biased', script(
                nodeWeights('b'),
                reports(plus(sumOf(getVar('inputs')), getVar('b')))
            )), 1);

            await run(report(forward('Net', 0)));
            network.setWeights([1, 1, 0]);
            const loss = await run(`<script>
                <block s="doDeclareVariables"><list><l>loss</l></list></block>
                <block s="doWarp"><script>
                <block s="doRepeat"><l>400</l><script>
                    <block s="doSetVar"><l>loss</l><l>0</l></block>
                    <block s="doForEach"><l>x</l>${list(-1, 0, 1, 2)}<script>
                        <block s="doChangeVar"><l>loss</l><block s="reportPower">
                            <block s="reportDifference">
                                ${item(1, forward('Net', getVar('x')))}
                                ${plus(times('<l>2</l>', getVar('x')), '<l>3</l>')}
                            </block><l>2</l>
                        </block></block>
                    </script></block>
                    <block s="doNNBackward">${getVar('loss')}</block>
                    <block s="doSetNNWeights"><l>Net</l>
                        <block s="reportDifference">
                            <block s="reportNNWeights"><l>Net</l></block>
                            ${times('<l>0.02</l>', '<block s="reportNNGradients"><l>Net</l></block>')}
                        </block>
                    </block>
                </script></block>
                </script></block>
                <block s="doReport">${getVar('loss')}</block>
            </script>`);

            assert(+loss < 1e-6, `loss ${+loss}`);
            const [w1, w2, b] = network.weights();
            assertClose(w1 * w2, 2, 1e-3, 'slope');
            assertClose(w2 * b, 3, 1e-3, 'offset');
        });

        it('should save and load them', async function() {
            const {network, node} = around(kernel(), 2);

            await run(report(forward('Net', 3, 4)));
            network.setWeights([1, 1, 1, 0.1 + 0.2, -1 / 3]);
            const before = +(await run(report(forward('Net', 3, 4)))).at(1);

            await SnapActions.openProject(ide().serializer.serialize(ide().stage));
            const loaded = workspace().getNetwork('Net'),
                weights = loaded.nodes.get(node.id).weights.get('k');

            assert(loaded !== network);
            assert.equal(weights.shape.join(), '2');
            assert.equal(loaded.weights().join(), network.weights().join());
            assert.equal(+(await run(report(forward('Net', 3, 4)))).at(1), before);
        });

        it('should copy them when duplicating a node', async function() {
            const {network, node} = around(kernel(), 2);

            await run(report(forward('Net', 3, 4)));
            const [copy] = network.duplicateNodes([node.id], {x: 0, y: 120});
            assert.equal(
                copy.weights.get('k').values().join(),
                node.weights.get('k').values().join()
            );
            assert(copy.weights.get('k') !== node.weights.get('k'));
            assert.equal(network.weights().length, 3 + 2 + 2);
        });
    });

    describe('compiling to a block', function() {
        // call the global custom block of that name with a list of inputs
        const callBlock = (name, ...inputs) =>
            `<custom-block s="${name} %l">${list(...inputs)}</custom-block>`;
        const flat = value => value && value.asArray ?
            value.asArray().map(flat) : +value;

        async function compiled(network, name) {
            useNetwork(network);
            const definition = await ide().nn.compile(network, name);
            assert(definition, 'no block was made');
            return definition;
        }

        it('should compute what the network computes', async function() {
            const network = layered('XOR', 2, 2, 'sigmoid', null, true);

            await compiled(network, 'my xor');
            for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1], [0.3, -2]]) {
                const expected = +network.forward([a, b, 1])[0],
                    out = await run(report(callBlock('my xor', a, b, 1)));
                assertClose(+out.at(1), expected, 1e-12, `${a}, ${b}`);
                assert.equal(out.length(), 1);
            }
        });

        it('should not need the network (or its blocks) afterwards', async function() {
            const network = layered('Net', 2, 2, 'relu'),
                expected = +network.forward([1, 2])[0],
                xml = network.toBlockXML(ide().nn.serializer(), 'alone');

            assert(!/NN|nn/.test(xml.replace(/inputs/g, '')), xml);
            await compiled(network, 'alone');
            // the weights are in the block: training on does not change it
            network.randomizeWeights();
            useNetwork(new NeuralNetwork('Other'));
            const out = await run(report(callBlock('alone', 1, 2)));
            assertClose(+out.at(1), expected, 1e-12);
        });

        it('should handle every kind of node, fixed edges and lists', async function() {
            const network = new NeuralNetwork('Mixed'),
                kernel = newDefinition('Kernel', `<script>
                    <block s="doDeclareNNNodeWeights"><l>k</l><list><l>2</l></list></block>
                    <block s="doDeclareNNNodeWeights"><l>b</l><list></list></block>
                    <block s="doReport"><block s="reportVariadicSum"><list>
                        <block s="reportVariadicSum"><block s="reportVariadicProduct"><list>
                            ${item(1, getVar('inputs'))}${getVar('k')}
                        </list></block></block>
                        ${getVar('b')}
                    </list></block></block>
                </script>`),
                image = network.addNode('input'),
                x = network.addNode('input'),
                filter = network.addNode('custom', null, kernel),
                relu = network.addNode('relu'),
                sigmoid = network.addNode('sigmoid'),
                sum = network.addNode('sum'),
                out1 = network.addNode('output'),
                out2 = network.addNode('output');

            network.setEdgeFixed(network.addEdge(image.id, filter.id, 1).id, true);
            network.addEdge(image.id, relu.id);
            network.addEdge(x.id, relu.id);
            network.addEdge(x.id, sigmoid.id);
            network.addEdge(filter.id, sigmoid.id);
            network.addEdge(relu.id, sum.id);
            network.addEdge(sigmoid.id, sum.id);
            network.addEdge(sum.id, out1.id);
            network.addEdge(filter.id, out2.id);
            useNetwork(network);
            workspace().definitions.push(kernel);

            // the node has not made its weights yet
            assert.equal(await ide().nn.compile(network, 'mixed'), null);

            const expected = await run(report(forward('Mixed', list(1, -2), 0.5)));
            assert.equal(network.weights().length, 8 + 3);
            assert(await ide().nn.compile(network, 'mixed'));
            const out = await run(report(callBlock('mixed', list(1, -2), 0.5)));

            assert.equal(out.length(), 2);
            assert.equal(flat(out.at(1)).length, 2);  // a list
            flat(out.at(1)).forEach((value, i) =>
                assertClose(value, flat(expected.at(1))[i], 1e-12, `output 1.${i}`)
            );
            assertClose(+out.at(2), +expected.at(2), 1e-12, 'output 2');
        });
    });

    describe('actions', function() {
        let SnapUndo;
        before(() => {
            SnapUndo = driver.globals().SnapUndo;
        });

        // the editor of the IDE, showing only the given network
        function edit(network) {
            const manager = ide().nn;

            useNetwork(network);
            SnapUndo.reset();
            manager.network = network;
            manager.refresh();
            return manager.graph.canvas;
        }
        const state = network => JSON.stringify(network.snapshot());
        const undo = () => ide().nn.undo();
        const redo = () => ide().nn.redo();
        const lastEvent = () => SnapUndo.allEvents[SnapUndo.allEvents.length - 1];
        const hiddenOf = network => network.nodesOfType('sum').map(node => node.id);

        it('should add a node as an action, and undo and redo it', async function() {
            const network = layered('Net', 2, 2, 'sum'),
                canvas = edit(network),
                before = state(network),
                node = await canvas.edit('addNNNode', copy =>
                    copy.addNode('relu', {x: 10, y: 20})
                );

            assert.equal(network.nodes.get(node.id).type, 'relu');
            assert.equal(lastEvent().type, 'addNNNode');
            assert.equal(lastEvent().owner, 'nn');
            const after = state(network);

            await undo();
            assert.equal(state(network), before);
            await redo();
            assert.equal(state(network), after);
        });

        it('should undo deleting nodes: their edges, weights and order', async function() {
            const network = layered('Net', 2, 2, 'sum'),
                canvas = edit(network),
                before = state(network);

            await canvas.removeNodes(hiddenOf(network));
            assert.equal(network.nodes.size, 3);
            assert.equal(network.edges.size, 0);
            assert.equal(lastEvent().type, 'removeNNNode');
            await undo();
            assert.equal(state(network), before);
            assert.equal(canvas.nodeMorphs.size, 5);
        });

        it('should undo connecting, disconnecting and cleaning up', async function() {
            const network = layered('Net', 2, 2, 'sum'),
                canvas = edit(network),
                all = Array.from(network.nodes.keys()),
                states = [state(network)],
                types = [];

            for (const change of [
                () => canvas.disconnect(all),
                () => canvas.cleanUp(),
                () => canvas.connectDensely(all),
                () => canvas.duplicate(hiddenOf(network)),
                () => canvas.stack(hiddenOf(network)),
                () => canvas.unstack(hiddenOf(network).slice(0, 1)),
                () => canvas.clickedPort('from', network.inputNodes()[0].id) ||
                    canvas.clickedPort('to', network.outputNodes()[0].id)
            ]) {
                await change();
                states.push(state(network));
                types.push(lastEvent().type);
            }
            assert.equal(
                types.join(),
                'deleteNNEdges,cleanUpNN,addNNEdges,duplicateNNNodes,' +
                    'stackNNNodes,unstackNNNodes,addNNEdges'
            );
            assert.equal(new Set(states).size, 8);  // each one did something

            for (let i = states.length - 2; i >= 0; i--) {
                await undo();
                assert.equal(state(network), states[i], `undo to ${i}`);
            }
            for (let i = 1; i < states.length; i++) {
                await redo();
                assert.equal(state(network), states[i], `redo to ${i}`);
            }
        });

        it('should undo changes to a weight', async function() {
            const network = layered('Net', 1, 1, 'sum'),
                canvas = edit(network),
                [edge] = Array.from(network.edges.values()),
                was = edge.weight;

            await canvas.edit('setNNEdgeWeight', copy => {
                copy.setEdgeWeight(edge.id, 1);
                copy.setEdgeFixed(edge.id, true);
            });
            assert.equal(edge.weight, 1);
            assert.equal(edge.fixed, true);
            assert.equal(network.weights().length, 1);
            await undo();
            assert.equal(edge.weight, was);
            assert.equal(edge.fixed, false);
        });

        it('should leave the training alone when undoing', async function() {
            const network = layered('Net', 2, 2, 'sum'),
                canvas = edit(network),
                [hidden] = hiddenOf(network),
                [first] = Array.from(network.edges.values());

            await canvas.edit('setNNNodePosition', copy =>
                copy.moveNode(hidden, {x: 300, y: 300})
            );
            await canvas.edit('deleteNNEdges', copy => copy.removeEdge(first.id));
            // a script trains the weights which are left
            network.setWeights(network.weights().map(() => 0.125));

            await undo();  // the edge is back where it was, as it was
            assert.equal(
                Array.from(network.edges.keys())[0],
                first.id
            );
            assert.equal(network.weights()[0], first.weight);
            assert.equal(network.weights().slice(1).join(), '0.125,0.125,0.125,0.125,0.125');
            await undo();  // the node as well, and nothing else has changed
            assert.equal(network.nodes.get(hidden).position.x, 0);
            assert.equal(network.weights().slice(1).join(), '0.125,0.125,0.125,0.125,0.125');
        });

        it('should not change anything when an edit cannot be made', async function() {
            const network = layered('Net', 2, 2, 'sum'),
                canvas = edit(network),
                before = state(network),
                events = SnapUndo.allEvents.length;

            // these two are connected already
            const result = await canvas.edit('addNNEdges', copy => copy.addEdge(
                network.inputNodes()[0].id,
                hiddenOf(network)[0]
            ));
            assert.equal(result, null);
            assert.equal(state(network), before);
            assert.equal(SnapUndo.allEvents.length, events);

            // and so is being disconnected from the server
            const sockets = ide().sockets,
                isConnected = sockets.isConnected;
            try {
                sockets.isConnected = () => false;
                assert.equal(await canvas.removeNodes(hiddenOf(network)), null);
            } finally {
                sockets.isConnected = isConnected;
            }
            assert.equal(state(network), before);
        });

        it('should add, rename and delete networks', async function() {
            const first = layered('First', 1, 1, 'sum'),
                manager = ide().nn,
                names = () => workspace().networkNames().join();

            edit(first);
            const second = await manager.addNetwork('Second');
            assert.equal(names(), 'First,Second');
            assert.equal(manager.currentNetwork(), second);  // shown
            assert.equal(lastEvent().type, 'addNN');
            await undo();
            assert.equal(names(), 'First');
            await redo();
            assert.equal(names(), 'First,Second');

            await manager.removeNetwork(first);
            assert.equal(names(), 'Second');
            await undo();
            assert.equal(names(), 'First,Second');
            assert.equal(state(workspace().getNetwork('First')), state(first));

            // there is always one network
            await manager.removeNetwork(workspace().getNetwork('Second'));
            await manager.removeNetwork(workspace().getNetwork('First'));
            assert.equal(names(), 'Neural Network 1');
            await undo();
            assert.equal(names(), 'First');
        });

        it('should make, rename and delete node types', async function() {
            const network = layered('Net', 1, 1, 'sum'),
                manager = ide().nn,
                {BlockEditorMorph} = driver.globals(),
                names = () => workspace().definitionNames().join(),
                closeEditors = () => driver.world().children.slice()
                    .filter(morph => morph instanceof BlockEditorMorph)
                    .forEach(morph => morph.destroy());

            edit(network);
            const double = await manager.addDefinition(
                'Double',
                `<script><block s="doReport">${
                    `<block s="reportVariadicProduct"><list><l>2</l>` +
                    `<block s="reportVariadicSum">${getVar('inputs')}</block>` +
                    `</list></block>`
                }</block></script>`
            );
            assert.equal(names(), 'Double');
            assert(manager.editorFor(double));  // opened to be edited
            assert(double.definition.id);
            closeEditors();
            assert.equal(lastEvent().type, 'makeCustomNNNode');

            await manager.duplicateDefinition(double);
            assert.equal(names(), 'Double,Double (2)');
            await undo();
            assert.equal(names(), 'Double');

            // a node of the type, and a run through its script
            const canvas = manager.graph.canvas,
                [hidden] = hiddenOf(network),
                node = await canvas.edit('addNNNode', copy => {
                    const made = copy.addNode('custom', {x: 0, y: 200}, double);
                    copy.addEdge(copy.inputNodes()[0].id, made.id, 1);
                    copy.addEdge(made.id, copy.outputNodes()[0].id, 1);
                    copy.removeNode(hidden);
                    return made;
                });
            assert.equal(network.nodes.get(node.id).definition, double);
            assert.equal(+(await run(report(forward('Net', 4)))).at(1), 8);

            // in use
            assert.equal(await manager.deleteDefinition(double), false);
            assert.equal(names(), 'Double');

            await undo();  // the node is gone again
            assert.equal(await manager.deleteDefinition(double), true);
            assert.equal(names(), '');
            await undo();  // the type is back, with its script
            assert.equal(names(), 'Double');
            await redo();
            assert.equal(names(), '');
            await undo();
            await redo();  // (twice: the type is made anew each time)
            await undo();
            await redo();  // deleted
            await undo();
            await redo();
            await undo();
            assert.equal(names(), 'Double');
            const restored = workspace().getDefinition('Double');
            await canvas.edit('addNNNode', copy => {
                const made = copy.addNode('custom', {x: 0, y: 200}, restored);
                copy.addEdge(copy.inputNodes()[0].id, made.id, 1);
                copy.addEdge(made.id, copy.outputNodes()[0].id, 1);
                copy.removeNode(hidden);
            });
            assert.equal(+(await run(report(forward('Net', 4)))).at(1), 8);
        });

        it('should give a collaborator the same networks', async function() {
            // what an action carries is enough to repeat it elsewhere
            const network = layered('Net', 2, 3, 'sum'),
                canvas = edit(network),
                replica = new NNWorkspace(),
                all = () => Array.from(network.nodes.keys());

            replica.networks = [
                NeuralNetwork.fromSnapshot(
                    JSON.parse(JSON.stringify(network.snapshot())),
                    () => null
                )
            ];
            const start = SnapUndo.allEvents.length;

            await canvas.removeNodes([hiddenOf(network)[1]]);
            await canvas.duplicate(hiddenOf(network));
            await canvas.connectDensely(all());
            await canvas.cleanUp();
            await canvas.disconnect([network.inputNodes()[0].id]);
            await ide().nn.addNetwork('Other');
            await canvas.edit('setNNEdgeWeight', copy => copy.setEdgeFixed(
                Array.from(copy.edges.keys())[0],
                true
            ));
            await undo();
            await undo();
            await redo();

            SnapUndo.allEvents.slice(start).forEach(event => {
                const sent = JSON.parse(JSON.stringify(event));
                replica.applyOps(sent.args[0], {});
            });
            assert.equal(
                replica.networkNames().join(),
                workspace().networkNames().join()
            );
            assert.equal(state(replica.getNetwork('Net')), state(network));
        });

        it('should be able to step back over each action in a replay', async function() {
            const network = layered('Net', 2, 2, 'sum'),
                canvas = edit(network),
                before = state(network);

            await canvas.removeNodes(hiddenOf(network));
            const event = lastEvent(),
                inverse = SnapUndo.getInverseEvent(event);

            assert.equal(inverse.type, 'removeNNNode');
            await SnapActions.applyEvent(inverse);
            assert.equal(state(network), before);
        });

        it('should leave nothing behind on a palette a node is dropped on', async function() {
            const {MorphicPreferences} = driver.globals(),
                tab = ide().currentTab;

            assert(MorphicPreferences.showNNTab);
            ide().spriteBar.tabBar.tabTo('nn');  // (palettes in view)
            try {
                await dropOnPalettes();
            } finally {
                ide().spriteBar.tabBar.tabTo(tab);
            }
        });

        async function dropOnPalettes() {
            const network = layered('Net', 2, 2, 'sum'),
                canvas = edit(network),
                manager = ide().nn,
                [first, second] = hiddenOf(network),
                strays = morph => morph.allChildren().filter(child =>
                    child.nodeId === first || child.nodeId === second);

            // on its own, onto the node palette
            const node = canvas.nodeMorphs.get(first),
                nodePalette = manager.palette.contents;
            nodePalette.add(node);
            nodePalette.reactToDropOf(node);
            await new Promise(resolve => setTimeout(resolve, 100));
            assert(!network.nodes.has(first));
            assert.equal(strays(manager.palette).length, 0);
            assert(!nodePalette.children.includes(node), 'still on the palette');

            // as a group, onto the block palette
            await undo();
            canvas.select([first, second]);
            const group = canvas.nodeMorphs.get(first).selectForEdit(),
                blockPalette = ide().palette;
            blockPalette.add(group);
            blockPalette.reactToDropOf(group);
            await new Promise(resolve => setTimeout(resolve, 100));
            assert(!network.nodes.has(first) && !network.nodes.has(second));
            assert.equal(strays(blockPalette).length, 0);
            assert(!blockPalette.children.includes(group), 'still on the palette');

            // and they come back on the canvas when undone
            await undo();
            assert.equal(canvas.nodeMorphs.get(first).parent, canvas);
        }

        it('should undo with ctrl-z in the Neural Network tab', function() {
            const tab = ide().currentTab;
            ide().setActiveEditor();  // no block editor
            try {
                ide().currentTab = 'nn';
                assert.equal(ide().getActiveEntity(), 'nn');
                ide().currentTab = 'scripts';
                assert.notEqual(ide().getActiveEntity(), 'nn');
            } finally {
                ide().currentTab = tab;
            }
        });
    });

    describe('editor', function() {
        it('should redraw the weights after a script changed them', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 2, 2, 'sum'),
                canvas = new NNFrameMorph(),
                ctx = driver.globals().document.createElement('canvas')
                    .getContext('2d');

            canvas.setNetwork(network);
            network.setWeights(network.weights().map(() => 0.5));

            // drawing a part of the canvas (because something on top of it
            // changed) is not a redraw of the weights
            canvas.render(ctx);
            assert.notEqual(canvas.shownWeightsVersion, network.weightsVersion);

            // at most ~10 times a second
            canvas.lastWeightsRender = Date.now();
            canvas.step();
            assert.notEqual(canvas.shownWeightsVersion, network.weightsVersion);
            canvas.lastWeightsRender = Date.now() - 150;
            canvas.step();
            assert.equal(canvas.shownWeightsVersion, network.weightsVersion);
        });

        it('should rebuild its nodes when the network changes', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 2, 2, 'sum'),
                canvas = new NNFrameMorph();

            canvas.setNetwork(network);
            assert.equal(canvas.nodeMorphs.size, 5);
            assert.equal(canvas.edges.length, 6);
            network.removeNode(network.inputNodes()[0].id);
            canvas.step();
            assert.equal(canvas.nodeMorphs.size, 4);
            assert.equal(canvas.edges.length, 4);
        });

        it('should draw input and output nodes as half circles', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 1, 1, 'sum'),
                canvas = new NNFrameMorph(),
                // is the node filled in near the top of its left / right side?
                corners = type => {
                    const node = network.nodesOfType(type)[0],
                        morph = canvas.nodeMorphs.get(node.id),
                        image = morph.fullImage(),
                        alphaAt = x => image.getContext('2d')
                            .getImageData(x, 15, 1, 1).data[3];
                    return [alphaAt(3) > 0, alphaAt(morph.width() - 4) > 0];
                };

            canvas.zoom = 1;  // (measured in pixels at 100%)
            canvas.setNetwork(network);
            // flat (filled to the corner) where there is no port, round
            // where the port is
            assert.equal(corners('input').join(), 'true,false');
            assert.equal(corners('output').join(), 'false,true');
            assert.equal(corners('sum').join(), 'false,false');

            const morphOf = type =>
                canvas.nodeMorphs.get(network.nodesOfType(type)[0].id);
            assert(!morphOf('input').input && morphOf('input').output);
            assert(morphOf('output').input && !morphOf('output').output);
        });

        it('should highlight the port a new edge starts from', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 1, 1, 'sum'),
                canvas = new NNFrameMorph(),
                [input] = network.inputNodes(),
                port = () => canvas.nodeMorphs.get(input.id).output;

            canvas.setNetwork(network);
            assert(!port().highlighted);
            canvas.clickedPort('from', input.id);
            assert(port().highlighted);
            canvas.cancelHangingEdge();
            assert(!port().highlighted);
        });

        it('should add to and take from the selection', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 2, 2, 'sum'),
                canvas = new NNFrameMorph(),
                [first, second] = network.inputNodes(),
                isShown = id => canvas.nodeMorphs.get(id).selected &&
                    canvas.nodeMorphs.get(id).output.highlighted;

            canvas.setNetwork(network);
            canvas.toggleSelection(first.id);
            canvas.toggleSelection(second.id);
            assert.equal(canvas.selections.join(), [first.id, second.id].join());
            assert(isShown(first.id) && isShown(second.id));
            canvas.toggleSelection(first.id);
            assert.equal(canvas.selections.join(), String(second.id));
            assert(!isShown(first.id) && isShown(second.id));

            // it survives a change of the network, as far as it can
            network.addNode('sum');
            canvas.step();
            assert(isShown(second.id));
            network.removeNode(second.id);
            canvas.step();
            assert.equal(canvas.selections.length, 0);
        });

        it('should offer what can be done with the selection', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 2, 2, 'sum'),
                canvas = new NNFrameMorph(),
                labels = menu => menu.items.map(item => String(item[0]));

            canvas.setNetwork(network);
            assert.equal(
                labels(canvas.userMenu()).join(' | '),
                'clean up | hide weights'
            );
            canvas.select(network.inputNodes().map(node => node.id));
            assert.equal(
                labels(canvas.selectionMenu()).join(' | '),
                'duplicate 2 nodes | connect 2 nodes densely | ' +
                    'disconnect 2 nodes | stack 2 nodes | delete 2 nodes | ' +
                    '0 | deselect'
            );
            assert.equal(
                labels(canvas.userMenu()).slice(-3).join(' | '),
                '0 | clean up | hide weights'
            );
        });

        it('should disconnect the selected nodes', async function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 2, 2, 'sum'),
                canvas = new NNFrameMorph(),
                hidden = network.nodesOfType('sum').map(node => node.id);

            canvas.setNetwork(network);
            canvas.select(network.inputNodes().map(node => node.id).concat(hidden));
            await canvas.disconnect(canvas.selections);
            assert.equal(network.edges.size, 2);  // hidden -> output
            assert.equal(canvas.edges.length, 2);
            assert.equal(canvas.selections.length, 4);  // still selected
        });

        it('should clean up: arrange the nodes in layers', async function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = layered('Net', 2, 3, 'sum'),
                canvas = new NNFrameMorph(),
                left = id => canvas.nodeMorphs.get(id).left() - canvas.origin.x,
                columnOf = type => Array.from(new Set(
                    network.nodesOfType(type).map(node => left(node.id))
                ));

            canvas.zoom = 1;  // (measured in pixels at 100%)
            canvas.setNetwork(network);  // all nodes on top of each other
            await canvas.cleanUp();
            assert.equal(columnOf('input').join(), '40');
            assert.equal(columnOf('sum').join(), '290');
            assert.equal(columnOf('output').join(), '540');
            // nothing overlaps
            const morphs = Array.from(canvas.nodeMorphs.values());
            morphs.forEach(a => morphs.forEach(b =>
                assert(a === b || !a.bounds.intersects(b.bounds))
            ));
        });

        it('should duplicate and connect the selected nodes', async function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                network = new NeuralNetwork('Net'),
                canvas = new NNFrameMorph(),
                input = network.addNode('input', {x: 0, y: 0}),
                hidden = network.addNode('sum', {x: 200, y: 0});

            canvas.setNetwork(network);
            canvas.select([hidden.id]);
            await canvas.duplicate(canvas.selections);
            await canvas.duplicate(canvas.selections);

            // below each other, and the newest copy is selected
            const column = network.nodesOfType('sum');
            assert.equal(column.length, 3);
            assert.equal(
                column.map(node => node.position.x + ',' + node.position.y).join(' '),
                '200,0 200,120 200,240'
            );
            assert.equal(canvas.selections.join(), String(column[2].id));

            canvas.select([input.id].concat(column.map(node => node.id)));
            await canvas.connectDensely(canvas.selections);
            assert.equal(network.edges.size, 3);
            assert.equal(canvas.edges.length, 3);
        });

        it('should draw nodes at the zoom of the blocks and of its own', async function() {
            const {Point, SyntaxElementMorph} = driver.globals(),
                NNFrameMorph = lookup('NNFrameMorph'),
                network = new NeuralNetwork('Net'),
                canvas = new NNFrameMorph(),
                input = network.addNode('input', {x: 100, y: 200}),
                sum = network.addNode('sum', {x: 300, y: 200}),
                blocks = SyntaxElementMorph.prototype.scale,
                morphOf = node => canvas.nodeMorphs.get(node.id),
                place = node => morphOf(node).position().subtract(canvas.origin);

            network.addEdge(input.id, sum.id);
            canvas.zoom = 1;  // (measured in pixels at 100%)
            canvas.setNetwork(network);
            assert.equal(morphOf(sum).width(), 100 * blocks);
            assert(place(sum).eq(new Point(300, 200).multiplyBy(blocks)));

            canvas.zoom = 0.5;
            canvas.rebuild();
            const scale = 0.5 * blocks;
            assert.equal(morphOf(sum).width(), 100 * scale);
            assert.equal(morphOf(sum).input.width(), 10 * scale);
            assert(place(sum).eq(new Point(300, 200).multiplyBy(scale)));
            // the edge still goes from port to port
            const [start, end] = canvas.endpoints(network.edgeBetween(input.id, sum.id));
            assert(start.add(canvas.position()).eq(morphOf(input).output.center()));
            assert(end.add(canvas.position()).eq(morphOf(sum).input.center()));

            // a drop is placed in the network's own units
            const morph = morphOf(sum);
            morph.setPosition(canvas.origin.add(new Point(200, 50)));
            await canvas.reactToDropOf(morph);
            assert.equal(sum.position.x, Math.round(200 / scale));
            assert.equal(sum.position.y, Math.round(50 / scale));

            // a change of the blocks' zoom is followed
            try {
                SyntaxElementMorph.prototype.scale = blocks * 2;
                canvas.step();
                assert.equal(canvas.nodeMorphs.get(sum.id).width(), 100 * scale * 2);
            } finally {
                SyntaxElementMorph.prototype.scale = blocks;
            }
        });

        it('should show the palette nodes at the zoom of the canvas', async function() {
            const {MorphicPreferences, Point} = driver.globals(),
                NNPaletteMorph = lookup('NNPaletteMorph'),
                manager = ide().nn,
                tab = ide().currentTab;

            assert(MorphicPreferences.showNNTab);
            useNetwork(layered('Net', 1, 1, 'sum'));
            ide().spriteBar.tabBar.tabTo('nn');
            const canvas = manager.graph.canvas,
                palette = manager.palette,
                sizeOf = () => palette.nodes.map(node => node.width());
            try {
                manager.refresh();
                canvas.setZoom(0.75);
                manager.refresh();
                const scale = canvas.scale();
                assert(sizeOf().every(size => Math.abs(size - 100 * scale) < 0.01),
                    `${sizeOf()} vs ${100 * scale}`);
                // and stay readable, and fit in
                canvas.setZoom(0.1);
                manager.refresh();
                assert(sizeOf().every(size =>
                    Math.abs(size - 100 * NNPaletteMorph.MIN_SCALE) < 0.01));
                canvas.setZoom(2);
                manager.refresh();
                assert(palette.nodes.every(node => node.height() <= palette.height()));
                assert(palette.nodes.every(node =>
                    palette.bounds.containsRectangle(node.bounds) ||
                        node.left() > palette.left()));  // (or scrolled to)

                // a node dragged out is exactly as big as those on the canvas,
                // and stays under the mouse where it was picked up
                canvas.setZoom(0.3);
                manager.refresh();
                const template = palette.nodes[2],
                    hand = driver.world().hand,
                    grip = new Point(0.25, 0.75),
                    at = template.position().add(grip.multiplyBy(template.width()));
                hand.setPosition(at);
                const copy = template.fullCopy();
                copy.isTemplate = false;
                copy.reactToTemplateCopy();
                assert.equal(copy.width(), 100 * canvas.scale());
                assert(copy.position().add(grip.multiplyBy(copy.width()))
                    .distanceTo(at) < 0.01);
                assert.equal(template.width(), 100 * NNPaletteMorph.MIN_SCALE);
            } finally {
                canvas.setZoom(lookup('NNFrameMorph').DEFAULT_ZOOM);
                ide().spriteBar.tabBar.tabTo(tab);
            }
        });

        it('should start at a zoom which shows a few layers', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                canvas = new NNFrameMorph();

            assert.equal(NNFrameMorph.DEFAULT_ZOOM, 0.6);
            assert.equal(canvas.zoom, 0.6);
            canvas.setNetwork(layered('Net', 1, 1, 'sum'));
            assert.equal(canvas.zoom, 0.6);  // (switching networks keeps it)
        });

        it('should zoom around a point and keep it in place', function() {
            const {Point} = driver.globals(),
                NNFrameMorph = lookup('NNFrameMorph'),
                network = new NeuralNetwork('Net'),
                canvas = new NNFrameMorph(),
                node = network.addNode('sum', {x: 400, y: 300});

            canvas.setNetwork(network);
            const point = canvas.nodeMorphs.get(node.id).center();
            canvas.setZoom(0.25, point);
            assert.equal(canvas.zoom, 0.25);
            const after = canvas.nodeMorphs.get(node.id).center();
            assert(after.distanceTo(point) < 1, `${after} vs ${point}`);
            assertClose(canvas.toModel(after).x, 450, 4);  // (whole pixels)

            canvas.setZoom(100);
            assert.equal(canvas.zoom, NNFrameMorph.MAX_ZOOM);
            canvas.setZoom(0);
            assert.equal(canvas.zoom, NNFrameMorph.MIN_ZOOM);
        });

        it('should zoom to fit a big network in the editor', async function() {
            const {MorphicPreferences} = driver.globals(),
                manager = ide().nn,
                tab = ide().currentTab;

            assert(MorphicPreferences.showNNTab);
            const network = useNetwork(layered('Net', 60, 10, 'sum'));
            ide().spriteBar.tabBar.tabTo('nn');
            try {
                manager.network = network;
                manager.refresh();
                const canvas = manager.graph.canvas,
                    frame = manager.graph;
                await canvas.cleanUp();
                canvas.zoomToFit();
                assert(canvas.zoom < 0.5, `zoom ${canvas.zoom}`);
                canvas.nodeMorphs.forEach(morph =>
                    assert(frame.bounds.containsRectangle(morph.bounds),
                        `node ${morph.nodeId} out of view`)
                );
                manager.refresh();
                assert.equal(
                    manager.graph.zoomLabel.labelString,
                    Math.round(canvas.zoom * 100) + '%'
                );
                // and the labels make way at that size
                assert(!canvas.showsAllLabels());
                canvas.setZoom(lookup('NNFrameMorph').DEFAULT_ZOOM);
            } finally {
                ide().spriteBar.tabBar.tabTo(tab);
            }
        });

        it('should drag and select a stack as one', async function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                NNNodeGroupMorph = lookup('NNNodeGroupMorph'),
                network = new NeuralNetwork('Net'),
                canvas = new NNFrameMorph(),
                ids = [0, 1, 2].map(i => network.addNode('sum', {x: 0, y: 130 * i}).id),
                loose = network.addNode('sum', {x: 300, y: 0}).id;

            canvas.setNetwork(network);
            await canvas.stack(ids);
            assert.equal(canvas.selections.sort().join(), ids.slice().sort().join());

            // drawn back to front, the front one says how many there are
            const order = canvas.children.filter(morph => ids.includes(morph.nodeId))
                .map(morph => morph.nodeId);
            assert.equal(order.join(), ids.join());
            const front = canvas.nodeMorphs.get(ids[2]);
            assert(front.isFrontOfStack && front.stackSize === 3);
            assert(!canvas.nodeMorphs.get(ids[0]).isFrontOfStack);

            // clicking one node of it selects all of them
            canvas.select([]);
            canvas.toggleSelection(ids[1]);
            assert.equal(canvas.selections.length, 3);
            canvas.toggleSelection(ids[0]);
            assert.equal(canvas.selections.length, 0);

            // dragging one drags the stack, without having to select it
            const group = canvas.nodeMorphs.get(ids[0]).selectForEdit();
            assert(group instanceof NNNodeGroupMorph);
            assert.equal(group.nodes().length, 3);
            assert.equal(canvas.nodeMorphs.get(loose).selectForEdit(),
                canvas.nodeMorphs.get(loose));
            group.destroy();  // (not dragged after all)
            canvas.rebuild();

            // the selection menu offers to take it apart
            canvas.select(ids);
            const labels = canvas.selectionMenu().items.map(item => String(item[0]));
            assert(labels.includes('unstack'), labels.join());
            assert(!labels.some(label => label.startsWith('stack')), labels.join());
            canvas.select([ids[0], loose]);
            assert(canvas.selectionMenu().items.map(item => String(item[0]))
                .includes('stack 4 nodes'));

            // every port can be clicked, though the next card covers a bit
            // of it (and the mouse is in whole pixels)
            canvas.nodeMorphs.forEach(morph => [morph.input, morph.output]
                .forEach(port => {
                    const center = port.center(),
                        near = [center, center.round(), center.add(0.9)];
                    near.forEach(point => assert.equal(
                        canvas.topMorphAt(point),
                        port,
                        `port of ${morph.nodeId} at ${point}`
                    ));
                })
            );

            await canvas.unstack([ids[1]]);
            assert(ids.every(id => network.nodes.get(id).stack === null));
            assert(!canvas.nodeMorphs.get(ids[2]).stackSize);
        });

        it('should drag the selected nodes together', async function() {
            const {Point} = driver.globals(),
                NNFrameMorph = lookup('NNFrameMorph'),
                NNNodeGroupMorph = lookup('NNNodeGroupMorph'),
                network = new NeuralNetwork('Net'),
                canvas = new NNFrameMorph(),
                a = network.addNode('sum', {x: 0, y: 0}),
                b = network.addNode('sum', {x: 0, y: 150}),
                other = network.addNode('sum', {x: 300, y: 0}),
                morphOf = node => canvas.nodeMorphs.get(node.id);

            network.addEdge(a.id, other.id);
            canvas.zoom = 1;  // (measured in pixels at 100%)
            canvas.setNetwork(network);

            // a node on its own is picked up on its own
            assert.equal(morphOf(a).selectForEdit(), morphOf(a));
            canvas.select([a.id, b.id]);
            assert.equal(morphOf(other).selectForEdit(), morphOf(other));

            // one of the selected ones: all of them, on a morph of their own
            const group = morphOf(a).selectForEdit();
            assert(group instanceof NNNodeGroupMorph);
            assert.equal(group.nodes().length, 2);
            assert.equal(morphOf(a).parent, group);
            assert.equal(morphOf(b).parent, group);
            assert.equal(morphOf(other).parent, canvas);

            // they move with it, and so do their edges
            const start = canvas.endpoints(network.edgeBetween(a.id, other.id))[0];
            group.moveBy(new Point(40, 25));
            const moved = canvas.endpoints(network.edgeBetween(a.id, other.id))[0];
            assert.equal(moved.x - start.x, 40);
            assert.equal(moved.y - start.y, 25);

            // dropped: both nodes have moved, and are back on the canvas
            canvas.add(group);
            await canvas.reactToDropOf(group);
            assert.equal(a.position.x + ',' + a.position.y, '40,25');
            assert.equal(b.position.x + ',' + b.position.y, '40,175');
            assert.equal(other.position.x + ',' + other.position.y, '300,0');
            assert.equal(morphOf(a).parent, canvas);
            assert.equal(canvas.selections.join(), [a.id, b.id].join());
        });

        it('should only label the edges under the mouse of a big network', function() {
            const NNFrameMorph = lookup('NNFrameMorph'),
                small = layered('Small', 2, 2, 'sum'),
                big = layered('Big', 5, 5, 'sum'),
                canvas = new NNFrameMorph(),
                ctx = driver.globals().document.createElement('canvas')
                    .getContext('2d'),
                labelled = () => {
                    canvas.render(ctx);
                    return canvas.edges.filter(edge => edge.labelBounds).length;
                };

            canvas.setNetwork(small);
            assert.equal(labelled(), 6);

            canvas.setNetwork(big);  // 30 edges
            assert(!canvas.showsAllLabels());
            assert.equal(labelled(), 0);
            canvas.focus = new Set([canvas.edges[3].id]);
            assert.equal(labelled(), 1);
            assert(canvas.edges[3].labelBounds);

            canvas.setShowsLabels(true);
            assert.equal(labelled(), 30);
            canvas.setShowsLabels(false);
            canvas.setNetwork(small);  // each network starts over
            assert.equal(labelled(), 6);
        });

        it('should keep the space of the (+) signs in the node editor', function() {
            const {BlockEditorMorph} = driver.globals(),
                BlockLabelPlaceHolderMorph = lookup('BlockLabelPlaceHolderMorph'),
                definition = newDefinition('Spaced'),
                editor = new BlockEditorMorph(
                    definition.definition,
                    ide().currentSprite
                ),
                hat = editor.body.contents.children[0],
                prototype = hat.parts()[0],
                signs = hat.allChildren()
                    .filter(morph => morph instanceof BlockLabelPlaceHolderMorph),
                isBlank = morph => {
                    const image = morph.fullImage(),
                        data = image.getContext('2d')
                            .getImageData(0, 0, image.width, image.height).data;
                    return data.every(value => value === 0);
                };

            assert(signs.length > 0);
            signs.forEach(sign => {
                assert(sign.isVisible);  // so the layout keeps counting it
                assert(sign.width() > 0);
                assert(isBlank(sign));
            });

            // laying the block out again does not change its size
            const width = prototype.width();
            prototype.fixLayout();
            hat.fixLayout();
            assert.equal(prototype.width(), width);
        });

        it('should select the nodes inside a dragged box', function() {
            const {Point} = driver.globals(),
                NNFrameMorph = lookup('NNFrameMorph'),
                NNSelectBox = lookup('NNSelectBox'),
                network = new NeuralNetwork('Net'),
                canvas = new NNFrameMorph(),
                near = network.addNode('input', {x: 20, y: 20}),
                far = network.addNode('output', {x: 400, y: 300});

            canvas.setNetwork(network);
            const origin = canvas.origin,
                morphs = Array.from(canvas.nodeMorphs.values()),
                // dragged up and to the left: the corners may come in any order
                selected = new NNSelectBox(origin.add(new Point(200, 200)))
                    .select(morphs, origin);

            assert.equal(selected.map(morph => morph.nodeId).join(), String(near.id));
            assert(!selected.some(morph => morph.nodeId === far.id));
        });
    });

    describe('saving', function() {
        const snapshot = () => JSON.stringify({
            definitions: workspace().definitions.map(definition => [
                definition.name,
                definition.definition.spec,
                definition.inputNames(),
                definition.body.expression.toString()
            ]),
            networks: workspace().networks.map(network => ({
                name: network.name,
                nextId: network.nextId,
                nodes: Array.from(network.nodes.values()).map(node => [
                    node.id, node.type, node.index,
                    node.definition && node.definition.name,
                    node.position.x, node.position.y
                ]),
                edges: Array.from(network.edges.values()).map(edge =>
                    [edge.id, edge.from, edge.to, edge.weight]
                )
            }))
        });

        it('should write nothing for a project without networks', function() {
            const xml = ide().serializer.serialize(ide().stage);
            assert(!xml.includes('neuralNetworks'));
        });

        it('should round-trip networks, exact weights and node scripts', async function() {
            const definition = newDefinition('Leaky <ReLU> & "co"', NNNodeDefinition.SCRIPTS.relu),
                network = useNetwork(layered('XOR', 2, 2, 'custom', definition)),
                second = workspace().addNetwork('Second');
            let offset = 0;

            workspace().definitions.push(definition);
            network.nodes.forEach(node =>
                network.moveNode(node.id, {x: 40 + 37 * offset++, y: 80 + 11 * offset})
            );
            // edge order must survive, not be re-derived from the ids
            network.removeEdge(Array.from(network.edges.keys())[1]);
            network.addEdge(1, 5, 0.1234567890123456);
            network.setNodeIndex(1, 2);
            ['output', 'sum', 'relu', 'sigmoid']
                .forEach(type => second.addNode(type, {x: 5, y: 6}));

            const before = snapshot(),
                xml = ide().serializer.serialize(ide().stage);

            assert(xml.includes('<neuralNetworks>'));
            assert(xml.includes('weight="0.1234567890123456"'));
            await SnapActions.openProject(xml);
            assert.equal(snapshot(), before);

            // loaded node scripts can run and be edited
            const loaded = workspace().definitions[0];
            assert(SnapActions._customBlocks[loaded.definition.id]);
            const result = await run(report(forward('XOR', 1, 0)));
            assert(result.at(1) instanceof GradValue);
        });

        it('should load a project from before this feature', async function() {
            const xml = ide().serializer.serialize(ide().stage);
            assert(!xml.includes('neuralNetworks'));
            await SnapActions.openProject(xml);
            assert.equal(workspace().networkNames().join(), 'Neural Network 1');
            assert(workspace().networks[0].isEmpty());
            assert.equal(ide().serializer.serialize(ide().stage).includes('neuralNetworks'), false);
        });

        it('should load networks while the tab setting is off', async function() {
            const {MorphicPreferences} = driver.globals(),
                network = useNetwork(new NeuralNetwork('Hidden'));

            network.addEdge(
                network.addNode('input').id,
                network.addNode('output').id,
                2
            );
            const shown = MorphicPreferences.showNNTab;
            try {
                MorphicPreferences.showNNTab = false;
                await SnapActions.openProject(ide().serializer.serialize(ide().stage));
                assert.equal(workspace().networkNames().join(), 'Hidden');
                assert.equal(+(await run(report(forward('Hidden', 4)))).at(1), 8);
            } finally {
                MorphicPreferences.showNNTab = shown;
            }
        });

        it('should leave out nodes of a type which no longer exists', async function() {
            // such as the bias node of an earlier version
            const network = useNetwork(layered('Net', 2, 2, 'sum')),
                hidden = Array.from(network.nodes.values())
                    .filter(node => node.type === 'sum'),
                xml = ide().serializer.serialize(ide().stage)
                    .replace(
                        `<node id="${hidden[0].id}" type="sum"`,
                        `<node id="${hidden[0].id}" type="bias"`
                    );

            assert(xml.includes('type="bias"'));
            await SnapActions.openProject(xml);
            const loaded = workspace().getNetwork('Net');
            assert.equal(loaded.nodes.size, 4);
            assert(!loaded.nodes.has(hidden[0].id));
            assert.equal(loaded.edges.size, 3);  // those of the other hidden node
            assert.equal(loaded.forward([1, 1]).length, 1);
        });
    });
});
